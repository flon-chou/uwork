"""本地知识库官方承载判据（US-CLI-75/103；§8.19.2；ADR-033）。

- 建库取账号级向量模型（平台经网关）并锁定于官方库记录；维度按云端目录
  ``embedding_dimensions`` 与 DimensionPolicy 校验；缺失/本地档未就绪显式拒绝不回落；
- 导入经官方端点与索引 worker（本地 Parser 解析、状态机 ready/error 显式），
  文档嵌入走辅助轮归属并逐调用带合成轮标识；
- 导入直接受理（无外发告知确认门，2026-12-27 裁定）；删库级联＋二次确认；锁定模型不可用
  显式失败；检索辅助轮归属；重建索引按保留源文件重派生态；跨账号隔离；
- 旧自研 manifest/docs.json 与自研句柄注册表不再产生。
"""

from __future__ import annotations

import asyncio
import base64
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from tests.support.knowledge_fake_cloud import (
    DEFAULT_DIMENSIONS,
    DEFAULT_EMBEDDING_MODEL,
    FakeCloud,
)
from tests.support.knowledge_stack import (
    ACCOUNT,
    SPACE_ID,
    official_kb_stack,
    wait_docs,
    write_import_file,
)
from uwork_kernel.api.kb import build_kb_router
from uwork_kernel.assembly.app import build_app
from uwork_kernel.knowledge.base import KbBlobStore
from uwork_kernel.knowledge.importer import LOCAL_PARSERS, sanitize_filename
from uwork_kernel.knowledge.metadata import KbMetadata
from uwork_kernel.knowledge.projection import (
    DOC_STATES,
    ERROR_CODES,
    KB_STATES,
    classify_error,
    doc_state_of,
    kb_state_of,
    project_document,
    project_uploaded_document,
)
from uwork_kernel.knowledge.provisioning import KbProvisioner
from uwork_kernel.knowledge.service import (
    KB_CONFIRM_REQUIRED,
    KB_EMBEDDING_LOCKED,
    KB_EMBEDDING_UNAVAILABLE,
    KB_NOT_FOUND,
    KbError,
)
from uwork_kernel.model.config import VECTOR_MODEL_REQUIRED, ModelConfigUnavailable
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    RuntimeAuthState,
)

OTHER_ACCOUNT = "m8k2pc6txq4a"
SECRET = b"kb-service-ticket-secret-0123456789"
@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(auth, "current", RuntimeAuthState("login-token", "gateway-token"))


@pytest.fixture()
def cloud() -> FakeCloud:
    server = FakeCloud().start()
    try:
        yield server
    finally:
        server.stop()


def _headers_of(call: dict[str, object]) -> dict[str, str]:
    raw = call.get("headers")
    if not isinstance(raw, dict):
        return {}
    return {str(key).lower(): str(value) for key, value in raw.items()}


async def test_create_kb_uses_account_vector_model_and_locks_official_record(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("政务资料库")
        assert meta.embedding_model == DEFAULT_EMBEDDING_MODEL
        assert meta.dimensions == DEFAULT_DIMENSIONS
        assert meta.collection == f"kb_{meta.kb_id}"
        kb_dir = stack.account_dir / "knowledge_bases" / meta.kb_id
        assert (kb_dir / "raw").is_dir()
        assert not (kb_dir / "manifest.json").exists()
        assert not (kb_dir / "docs.json").exists()
        record = await stack.storage.get_knowledge_base(stack.account, meta.kb_id)
        assert record is not None
        config = record.data.embedding_model_config
        assert config.type == "uwork_gateway_credential"
        assert config.model == DEFAULT_EMBEDDING_MODEL
        assert config.dimensions == DEFAULT_DIMENSIONS
        assert record.data.chunker_config is not None
        assert record.data.chunker_config.type == "approx_token"
        credential = await stack.storage.get_credential(
            stack.account, config.credential_id
        )
        assert credential is not None
        # 凭证明文红线：官方记录只存占位串，真实令牌由运行时凭证解析
        assert credential.data["api_key"] == GATEWAY_TOKEN_PLACEHOLDER
        views = await stack.service.list_kbs()
        assert len(views) == 1
        view = views[0]
        assert set(view) == {
            "kb_id",
            "name",
            "description",
            "doc_count",
            "created_at",
            "updated_at",
            "state",
        }
        assert view["kb_id"] == meta.kb_id
        assert view["name"] == "政务资料库"
        assert view["description"] == ""
        assert view["doc_count"] == 0
        assert view["created_at"] and view["updated_at"]
        assert view["state"] == "idle"


@pytest.mark.parametrize(
    ("embedding_model_id",),
    [(None,), ("",), ("byok:abc",), ("unknown-provider/no-such-model",)],
)
async def test_create_kb_rejects_missing_or_local_model_without_fallback(
    tmp_path: Path, cloud: FakeCloud, embedding_model_id: str | None
) -> None:
    cloud.defaults["embedding_model_id"] = embedding_model_id
    async with official_kb_stack(tmp_path, cloud) as stack:
        with pytest.raises(ModelConfigUnavailable) as exc:
            await stack.service.create_kb("不可建")
        assert exc.value.code == VECTOR_MODEL_REQUIRED
        assert await stack.storage.list_knowledge_bases(stack.account) == []


async def test_import_pipeline_reaches_ready_and_embeds_via_aux_round(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("资料")
        doc = write_import_file(
            tmp_path, "note.md", "# 标题\n" + "政务文档整理素材。" * 400
        )
        runs = await stack.service.import_docs(meta.kb_id, [doc])
        assert runs[0]["state"] == "processing"
        assert runs[0]["size"] == doc.path.stat().st_size
        assert "status" not in runs[0] and "chunks" not in runs[0]
        doc_id = runs[0]["doc_id"]
        settled = await wait_docs(stack.service, meta.kb_id, [doc_id])
        run = settled[0]
        assert set(run) == {
            "doc_id",
            "filename",
            "size",
            "content_type",
            "state",
            "error_code",
            "error_detail",
            "summary",
            "created_at",
            "updated_at",
        }
        assert run["state"] == "ready", run["error_detail"]
        assert run["size"] == doc.path.stat().st_size
        assert run["content_type"] == "text/markdown"
        assert run["error_code"] is None and run["error_detail"] is None
        stored = await stack.storage.get_knowledge_document(
            stack.account, meta.kb_id, doc_id
        )
        assert stored is not None and stored.data.chunk_count > 1, "长文应分为多块"
        raw_dir = stack.account_dir / "knowledge_bases" / meta.kb_id / "raw"
        assert (raw_dir / doc_id).is_file()
        assert (stack.account_dir / "knowledge_bases" / "index").exists()
        calls = cloud.embedding_snapshot()
        assert calls, "文档分块经统一嵌入出口外发"
        headers = _headers_of(calls[0])
        assert headers["x-uwork-reply-id"] == stack.aux.reply_id
        assert headers["x-uwork-request-id"].startswith("krq")
        assert stack.aux.opened, "文档嵌入走辅助轮归属"
        assert all(space_id == SPACE_ID for space_id, _ in stack.aux.opened)
        assert any(model_id == meta.embedding_model for _, model_id in stack.aux.opened)
        # 其余辅助轮是导入后的简介自动生成（账号级对话模型，§8.19.2 保留件 7）
        assert {model_id for _, model_id in stack.aux.opened} <= {
            meta.embedding_model,
            "qwen3.8-flash",
        }
        # 本地解析器注册表只含官方本地 Parser（解析阶段零外发）
        assert {type(parser).__name__ for parser in LOCAL_PARSERS} == {
            "TextParser",
            "PDFParser",
            "WordParser",
            "ExcelParser",
            "PPTParser",
            "ImageParser",
        }


async def test_batch_import_all_documents_ready_with_serialized_auxiliary_rounds(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    """同时上传多份文档：辅助轮本机串行＋收口唤醒投递，全部文档就绪不判失败。"""
    from tests.support.knowledge_stack import AUTH
    from tests.support.schema import create_platform_schema
    from uwork_kernel.turn.auxiliary import AuxiliaryRoundService
    from uwork_kernel.turn.ledger import RoundBilling
    from uwork_kernel.turn.round import RoundCloseCoordinator
    from uwork_kernel.turn.settle import SettleOutboxWorker
    from uwork_kernel.turn.store import PendingReplyStore

    cloud.embedding_delay = 0.02

    platform_db = tmp_path / "accounts" / ACCOUNT / "platform.db"
    create_platform_schema(platform_db)
    billing = RoundBilling(cloud.base_url, auth_state=AUTH)
    store = PendingReplyStore(platform_db)
    holder: dict[str, SettleOutboxWorker] = {}

    def _on_terminal() -> None:
        worker = holder.get("worker")
        if worker is not None:
            worker.kick()

    coordinator = RoundCloseCoordinator(
        store, db_path=platform_db, cloud=billing, on_terminal=_on_terminal
    )
    aux = AuxiliaryRoundService(
        billing=billing, pending=store, coordinator=coordinator, db_path=platform_db
    )
    worker = SettleOutboxWorker(
        platform_db, store, billing, coordinator, interval_seconds=3600.0
    )
    holder["worker"] = worker
    await worker.start()
    try:
        async with official_kb_stack(tmp_path, cloud, aux=aux) as stack:
            meta = await stack.service.create_kb("批量导入")
            docs = [
                write_import_file(
                    tmp_path,
                    f"doc-{index}.md",
                    f"文档 {index} 正文。" + "政务文档整理素材。" * 120,
                )
                for index in range(4)
            ]
            runs = await stack.service.import_docs(meta.kb_id, docs)
            settled = await wait_docs(
                stack.service,
                meta.kb_id,
                [run["doc_id"] for run in runs],
                timeout=20.0,
            )
            assert [doc["state"] for doc in settled] == ["ready"] * len(docs), [
                (doc["doc_id"], doc["state"], doc["error_detail"]) for doc in settled
            ]
            assert cloud.close_snapshot()
    finally:
        await worker.stop()


async def test_import_accepts_directly_without_disclosure_gate(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    """取消外发告知确认门后导入直接受理，disclosure 端点退役（ADR-046）。"""
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("资料")
        doc = write_import_file(tmp_path, "a.txt", "内容")
        runs = await stack.service.import_docs(meta.kb_id, [doc])
        assert runs and runs[0]["state"] == "processing"
        app = FastAPI()
        app.include_router(build_kb_router(stack.service))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            trust_env=False,
        ) as client:
            retired = await client.post(
                f"/v1/kb/{meta.kb_id}/disclosure", json={"files": []}
            )
            assert retired.status_code == 404
            direct = await client.post(
                f"/v1/kb/{meta.kb_id}/import",
                json={"files": [{"filename": "b.txt", "content_b64": "eA=="}]},
            )
            assert direct.status_code == 200, direct.text
            assert direct.json()["runs"][0]["state"] == "processing"


async def test_import_failure_explicit_error_state(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("失败显式")
        bad = write_import_file(tmp_path, "broken.pdf", b"\x00\x01 not a pdf")
        runs = await stack.service.import_docs(
            meta.kb_id, [bad]
        )
        run = (await wait_docs(stack.service, meta.kb_id, [runs[0]["doc_id"]]))[0]
        assert run["state"] == "failed"
        assert run["error_code"] in ERROR_CODES
        assert run["error_detail"], "失败必须显式置原因"
        views = await stack.service.list_kbs()
        assert views[0]["state"] == "attention"


async def test_delete_kb_cascades_with_confirmation(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("待删")
        doc = write_import_file(tmp_path, "x.txt", "素材" * 50)
        runs = await stack.service.import_docs(
            meta.kb_id, [doc]
        )
        await wait_docs(stack.service, meta.kb_id, [runs[0]["doc_id"]])
        with pytest.raises(KbError) as exc:
            await stack.service.delete_kb(meta.kb_id, confirm=False)
        assert exc.value.code == KB_CONFIRM_REQUIRED
        result = await stack.service.delete_kb(meta.kb_id, confirm=True)
        assert result == {"kb_id": meta.kb_id, "removed_docs": 1}
        kb_dir = stack.account_dir / "knowledge_bases" / meta.kb_id
        assert not kb_dir.exists()
        assert await stack.storage.get_knowledge_base(stack.account, meta.kb_id) is None
        with pytest.raises(KbError) as missing:
            await stack.service.list_docs(meta.kb_id)
        assert missing.value.code == KB_NOT_FOUND
        assert await stack.service.list_kbs() == []
        assert not await stack.vector_store.has_collection(meta.collection)


async def test_account_isolation(tmp_path: Path, cloud: FakeCloud) -> None:
    async with (
        official_kb_stack(tmp_path, cloud, account=ACCOUNT) as first,
        official_kb_stack(tmp_path, cloud, account=OTHER_ACCOUNT) as second,
    ):
        meta = await first.service.create_kb("A 的库")
        assert await second.service.list_kbs() == []
        with pytest.raises(KbError) as exc:
            await second.service.list_docs(meta.kb_id)
        assert exc.value.code == KB_NOT_FOUND
        assert await second.storage.get_knowledge_base(OTHER_ACCOUNT, meta.kb_id) is None
        assert cloud.embedding_snapshot() == []


async def test_locked_embedding_unavailable_explicit_without_fallback(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("锁模型")
        record = await stack.storage.get_knowledge_base(stack.account, meta.kb_id)
        assert record is not None
        credential_id = record.data.embedding_model_config.credential_id
        assert await stack.storage.delete_credential(stack.account, credential_id)
        doc = write_import_file(tmp_path, "u.md", "素材" * 20)
        with pytest.raises(KbError) as import_exc:
            await stack.service.import_docs(
                meta.kb_id, [doc]
            )
        assert import_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        with pytest.raises(KbError) as search_exc:
            await stack.service.search(meta.kb_id, "素材")
        assert search_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        with pytest.raises(KbError) as rebuild_exc:
            await stack.service.rebuild_index(meta.kb_id, confirm=True)
        assert rebuild_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        assert cloud.embedding_snapshot() == []
        assert stack.aux.opened == []


async def test_search_scoped_to_attached_kb_only(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb_a = await stack.service.create_kb("甲库")
        kb_b = await stack.service.create_kb("乙库")
        doc_a = write_import_file(
            tmp_path, "a-only.md", "甲库独有素材：AlphaMark 项目档案。" * 300
        )
        doc_b = write_import_file(
            tmp_path, "b-only.md", "乙库独有素材：BetaMark 项目档案。" * 300
        )
        run_a = (
            await stack.service.import_docs(
                kb_a.kb_id, [doc_a]
            )
        )[0]
        run_b = (
            await stack.service.import_docs(
                kb_b.kb_id, [doc_b]
            )
        )[0]
        await wait_docs(stack.service, kb_a.kb_id, [run_a["doc_id"]])
        await wait_docs(stack.service, kb_b.kb_id, [run_b["doc_id"]])

        hits_a = await stack.service.search(kb_a.kb_id, "AlphaMark 项目")
        assert hits_a, "甲库检索命中"
        assert all(hit["document_id"] == run_a["doc_id"] for hit in hits_a)
        hits_b = await stack.service.search(kb_b.kb_id, "BetaMark 项目")
        assert hits_b, "乙库检索命中"
        assert all(hit["document_id"] == run_b["doc_id"] for hit in hits_b)
        # 检索查询嵌入走辅助轮归属并带合成轮标识（后台摘要辅助轮可能并发插入，不取末位）
        assert (SPACE_ID, kb_a.embedding_model or kb_b.embedding_model) in stack.aux.opened
        headers = _headers_of(cloud.embedding_snapshot()[-1])
        assert headers["x-uwork-reply-id"] == stack.aux.reply_id


async def test_rebuild_index_derived_state(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("重建")
        doc = write_import_file(tmp_path, "r.md", "重建素材 RebuildMark。" * 400)
        runs = await stack.service.import_docs(
            meta.kb_id, [doc]
        )
        old_id = runs[0]["doc_id"]
        first = (await wait_docs(stack.service, meta.kb_id, [old_id]))[0]
        assert first["state"] == "ready"
        assert await stack.service.search(meta.kb_id, "RebuildMark")
        with pytest.raises(KbError) as exc:
            await stack.service.rebuild_index(meta.kb_id, confirm=False)
        assert exc.value.code == KB_CONFIRM_REQUIRED
        rebuilt = await stack.service.rebuild_index(meta.kb_id, confirm=True)
        assert rebuilt, "重建按保留源文件重走官方管线"
        new_id = rebuilt[0]["doc_id"]
        assert new_id != old_id
        after = (await wait_docs(stack.service, meta.kb_id, [new_id]))[0]
        assert after["state"] == "ready", after["error_detail"]
        hits = await stack.service.search(meta.kb_id, "RebuildMark")
        assert hits and all(hit["document_id"] == new_id for hit in hits)
        raw_dir = stack.account_dir / "knowledge_bases" / meta.kb_id / "raw"
        assert (raw_dir / new_id).is_file()
        assert not (raw_dir / old_id).exists()
        assert await stack.storage.get_knowledge_document(stack.account, meta.kb_id, old_id) is None


async def test_create_kb_rejects_bad_dimension_policy(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    """维度不符合官方 DimensionPolicy 时按锁定语义拒绝（KB_EMBEDDING_LOCKED）。"""
    async with official_kb_stack(tmp_path, cloud) as stack:
        from agentscope.app.rag.knowledge_base_manager import (
            DimensionPolicy,
            DimensionPolicyKind,
        )

        async def fixed_policy() -> DimensionPolicy:
            return DimensionPolicy(kind=DimensionPolicyKind.FIXED, dimension=1024)

        stack.manager.get_dimension_policy = fixed_policy  # type: ignore[method-assign]
        with pytest.raises(KbError) as exc:
            await stack.service.create_kb("维度不合")
        assert exc.value.code == KB_EMBEDDING_LOCKED


async def test_create_kb_dimension_comes_from_catalog_without_guessing(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    """建库维度取云端目录 embedding_dimensions（非官方卡值）；维度缺失不猜。"""
    cloud.catalog = [
        {
            "model_id": DEFAULT_EMBEDDING_MODEL,
            "is_available": True,
            "model_purpose": "embedding",
            "billing_profile": "embedding_input",
            "embedding_dimensions": 1024,
            "embedding_dimension_options": [1024],
            "embedding_dimension_default": 1024,
        }
    ]
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("目录维度")
        assert meta.dimensions == 1024
        record = await stack.storage.get_knowledge_base(stack.account, meta.kb_id)
        assert record is not None
        assert record.data.embedding_model_config.dimensions == 1024

    cloud.catalog = [
        {
            "model_id": DEFAULT_EMBEDDING_MODEL,
            "is_available": True,
            "model_purpose": "embedding",
            "billing_profile": "embedding_input",
            "embedding_dimensions": None,
            "embedding_dimension_options": [1024],
            "embedding_dimension_default": 1024,
        }
    ]
    async with official_kb_stack(tmp_path / "missing", cloud) as stack:
        with pytest.raises(ModelConfigUnavailable) as exc:
            await stack.service.create_kb("缺维度")
        assert exc.value.code == VECTOR_MODEL_REQUIRED
        assert await stack.storage.list_knowledge_bases(stack.account) == []


async def test_locked_embedding_unavailable_when_catalog_unavailable(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    """建库锁定的平台嵌入模型在目录中不可用：导入/检索/重建显式失败不回落。"""
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("目录停用")
        cloud.catalog = [
            {
                "model_id": meta.embedding_model,
                "is_available": False,
                "embedding_dimensions": meta.dimensions,
            }
        ]
        doc = write_import_file(tmp_path, "gone.md", "素材" * 20)
        with pytest.raises(KbError) as import_exc:
            await stack.service.import_docs(
                meta.kb_id, [doc]
            )
        assert import_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        with pytest.raises(KbError) as search_exc:
            await stack.service.search(meta.kb_id, "素材")
        assert search_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        with pytest.raises(KbError) as rebuild_exc:
            await stack.service.rebuild_index(meta.kb_id, confirm=True)
        assert rebuild_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        assert cloud.embedding_snapshot() == []


async def test_update_kb_metadata_and_listing(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        assert isinstance(stack.service.metadata, KbMetadata)
        kb = await stack.service.create_kb("旧名")
        updated = await stack.service.metadata.update_kb(kb.kb_id, name=" 新名 ")
        assert updated["kb_id"] == kb.kb_id
        assert updated["name"] == "新名"
        assert updated["description"] == ""
        assert updated["created_at"]
        views = await stack.service.list_kbs()
        assert views[0]["name"] == "新名"
        assert views[0]["description"] == ""
        partial = await stack.service.metadata.update_kb(kb.kb_id)
        assert partial["name"] == "新名"
        assert partial["description"] == ""
        duplicate = await stack.service.create_kb("新名")
        listed = await stack.service.list_kbs()
        assert len(listed) == 2
        assert {row["kb_id"] for row in listed} == {kb.kb_id, duplicate.kb_id}


async def test_update_kb_endpoint_validation_and_missing(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("端点改")
        app = FastAPI()
        app.include_router(build_kb_router(stack.service))
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://kernel",
            trust_env=False,
        ) as client:
            updated = await client.patch(
                f"/v1/kb/{kb.kb_id}", json={"name": "端点新名"}
            )
            assert updated.status_code == 200, updated.text
            body = updated.json()
            assert body["kb_id"] == kb.kb_id
            assert body["name"] == "端点新名"
            assert body["description"] == ""
            assert body["created_at"]
            rejected = await client.patch(
                f"/v1/kb/{kb.kb_id}", json={"description": "手写简介"}
            )
            assert rejected.status_code == 422, "产品端点不接受 description 写入"
            empty = await client.patch(
                f"/v1/kb/{kb.kb_id}", json={"name": "   "}
            )
            assert empty.status_code == 422
            missing = await client.patch(
                "/v1/kb/missing-kb", json={"name": "不存在"}
            )
            assert missing.status_code == 404
            assert missing.json()["detail"]["code"] == KB_NOT_FOUND
            created_empty = await client.post("/v1/kb", json={"name": " "})
            assert created_empty.status_code == 422
            created_with_description = await client.post(
                "/v1/kb", json={"name": "带简介", "description": "手写简介"}
            )
            assert created_with_description.status_code == 422, "建库请求体只含名称"


def test_projection_error_classification_covers_six_classes() -> None:
    cases = {
        "unreadable": "ValueError: Failed to parse 'bad.pdf' as PDF: broken",
        "scanned": "ValueError: 扫描件没有文字层（no text layer）",
        "timeout": "TimeoutError: request timed out after 30s",
        "quota": "AuxiliaryRoundError: 积分不足 quota exhausted",
        "service": "HTTPException: 平台服务不可用 service unavailable",
        "unknown": "RuntimeError: unexpected worker crash",
    }
    for code, raw in cases.items():
        assert classify_error(raw) == code
    assert classify_error(None) == "unknown"
    assert set(ERROR_CODES) == set(cases)


def test_image_document_rejection_classifies_as_scanned() -> None:
    """图片文档显式失败的原文按扫描件类归类（§8.12／§8.19.2 保留件 4）。"""
    raw = (
        "UnsupportedEmbeddingInput: 这份文件是图片或扫描件，"
        "没有可读取的文字，无法用于检索"
    )
    assert classify_error(raw) == "scanned"


def test_projection_states_and_document_fields() -> None:
    assert doc_state_of("pending") == "processing"
    assert doc_state_of("parsing") == "processing"
    assert doc_state_of("chunking") == "processing"
    assert doc_state_of("indexing") == "processing"
    assert doc_state_of("ready") == "ready"
    assert doc_state_of("error") == "failed"
    assert set(DOC_STATES) == {"processing", "ready", "failed"}
    assert kb_state_of({"error": 0, "pending": 0, "ready": 2}) == "idle"
    assert kb_state_of({"error": 0, "indexing": 1, "ready": 1}) == "processing"
    assert kb_state_of({"error": 1, "indexing": 0}) == "attention"
    assert set(KB_STATES) == {"idle", "processing", "attention"}
    doc = project_document(
        {
            "id": "doc1",
            "filename": "a.pdf",
            "size": 12,
            "content_type": "application/pdf",
            "status": "error",
            "error": "ValueError: Failed to parse 'a.pdf' as PDF: corrupt",
            "chunk_count": 9,
            "created_at": "2026-12-24T00:00:00Z",
            "updated_at": "2026-12-24T00:01:00Z",
        }
    )
    assert set(doc) == {
        "doc_id",
        "filename",
        "size",
        "content_type",
        "state",
        "error_code",
        "error_detail",
        "summary",
        "created_at",
        "updated_at",
    }
    assert doc["summary"] == ""
    assert doc["state"] == "failed"
    assert doc["error_code"] == "unreadable"
    assert doc["error_detail"].startswith("ValueError:")
    assert "chunk_count" not in doc and "status" not in doc
    uploaded = project_uploaded_document(
        doc_id="d2",
        filename="a.md",
        size=3,
        content_type="text/markdown",
        status="pending",
        now=0.0,
    )
    assert uploaded["state"] == "processing"
    assert uploaded["summary"] == ""
    assert uploaded["created_at"] == "1970-01-01T00:00:00Z"


async def test_list_docs_keyword_filters_by_name(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("筛选")
        alpha = write_import_file(tmp_path, "alpha.md", "Alpha 内容")
        beta = write_import_file(tmp_path, "beta.md", "Beta 内容")
        await stack.service.import_docs(
            meta.kb_id, [alpha, beta]
        )
        rows = await stack.service.list_docs(meta.kb_id, keyword="alpha")
        assert [row["filename"] for row in rows] == ["alpha.md"]


def test_kb_router_builder_exposed() -> None:
    assert callable(build_kb_router)
    assert callable(KbProvisioner.create_kb)


def test_blob_store_raw_layout_and_filename_sanitize(tmp_path: Path) -> None:
    store = KbBlobStore(tmp_path / "knowledge_bases")
    path = store._path_for("kb/kbabc/doc1")  # noqa: SLF001
    assert path == (tmp_path / "knowledge_bases" / "kbabc" / "raw" / "doc1").resolve()
    with pytest.raises(ValueError):
        store._path_for("kb/../escape/doc1")  # noqa: SLF001
    for evil in ("/etc/passwd", "../evil", "a\\b", "a\x00b", "名" * 128):
        with pytest.raises(ValueError, match="非法导入文件名"):
            sanitize_filename(evil)
    assert sanitize_filename("正常文件.md") == "正常文件.md"


async def test_build_app_kb_wiring_and_endpoints_with_ticket(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, cloud: FakeCloud
) -> None:
    """build_app 完整装配：票据门、账号默认模型、告知门、辅助轮计费与挂库持久化。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    data_root = tmp_path / "data-root"
    auth_state = RuntimeAuthState("login-token", "gateway-token")
    app = build_app(
        data_root,
        secret=SECRET,
        server_url=cloud.base_url,
        account_id=ACCOUNT,
        auth_state=auth_state,
    )
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    transport = httpx.ASGITransport(app=app)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=transport, base_url="http://kernel", headers=headers, trust_env=False
        ) as client:
            empty = await client.get("/v1/kb")
            assert empty.status_code == 200 and empty.json() == {"kbs": []}
            created = await client.post("/v1/kb", json={"name": "端点库"})
            assert created.status_code == 200, created.text
            created_body = created.json()
            assert set(created_body) == {
                "kb_id",
                "name",
                "description",
                "doc_count",
                "created_at",
                "updated_at",
                "state",
            }
            assert created_body["doc_count"] == 0
            assert created_body["state"] == "idle"
            kb_id = created_body["kb_id"]
            listed = await client.get("/v1/kb")
            assert listed.status_code == 200
            listed_row = listed.json()["kbs"][0]
            assert listed_row["name"] == "端点库"
            assert set(listed_row) == {
                "kb_id",
                "name",
                "description",
                "doc_count",
                "created_at",
                "updated_at",
                "state",
            }
            content = ("端点素材 AlphaMark 独特内容。" * 200).encode()
            payload_b64 = base64.b64encode(content).decode()
            files = [{"filename": "note.md", "content_b64": payload_b64}]
            imported = await client.post(
                f"/v1/kb/{kb_id}/import",
                json={"files": files},
            )
            assert imported.status_code == 200, imported.text
            runs = imported.json()["runs"]
            assert runs[0]["state"] == "processing"
            assert "status" not in runs[0] and "chunks" not in runs[0]
            doc_id = runs[0]["doc_id"]
            deadline = 15.0
            ready = False
            for _ in range(int(deadline / 0.1)):
                docs_resp = await client.get(f"/v1/kb/{kb_id}/docs")
                assert docs_resp.status_code == 200
                assert isinstance(docs_resp.json()["summary_pending"], bool)
                row = next(
                    (d for d in docs_resp.json()["docs"] if d["doc_id"] == doc_id),
                    None,
                )
                if row is not None and row["state"] in ("ready", "failed"):
                    assert row["state"] == "ready", row
                    assert set(row) == {
                        "doc_id",
                        "filename",
                        "size",
                        "content_type",
                        "state",
                        "error_code",
                        "error_detail",
                        "summary",
                        "created_at",
                        "updated_at",
                    }
                    assert "status" not in row and "chunks" not in row
                    ready = True
                    break
                await asyncio.sleep(0.1)
            assert ready, "官方索引未就绪"
            calls = cloud.embedding_snapshot()
            assert calls
            reply_id = _headers_of(calls[0])["x-uwork-reply-id"]
            assert reply_id.startswith("aux_")
            prechecks = cloud.precheck_snapshot()
            assert any(
                p.get("round_kind") == "auxiliary"
                and p.get("reply_id") == reply_id
                and p.get("session_id") is None
                for p in prechecks
            ), prechecks
            searched = await client.post(
                f"/v1/kb/{kb_id}/search", json={"query": "AlphaMark"}
            )
            assert searched.status_code == 200, searched.text
            assert searched.json()["results"]
            denied_rebuild = await client.post(
                f"/v1/kb/{kb_id}/rebuild", json={"confirm": False}
            )
            assert denied_rebuild.status_code == 422
            assert denied_rebuild.json()["detail"]["code"] == KB_CONFIRM_REQUIRED
            rebuilt = await client.post(
                f"/v1/kb/{kb_id}/rebuild", json={"confirm": True}
            )
            assert rebuilt.status_code == 200, rebuilt.text
            new_doc_id = rebuilt.json()["runs"][0]["doc_id"]
            assert rebuilt.json()["runs"][0]["state"] == "processing"
            for _ in range(int(deadline / 0.1)):
                docs_resp = await client.get(f"/v1/kb/{kb_id}/docs")
                row = next(
                    (d for d in docs_resp.json()["docs"] if d["doc_id"] == new_doc_id),
                    None,
                )
                if row is not None and row["state"] in ("ready", "failed"):
                    assert row["state"] == "ready", row
                    break
                await asyncio.sleep(0.1)
            else:
                pytest.fail("重建后索引未就绪")
            agent = await client.post("/agent/", json={"name": "kb-agent"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]
            session = await client.post(
                "/sessions/", json={"agent_id": agent_id, "name": "kb-session"}
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            patched = await client.patch(
                f"/sessions/{session_id}",
                params={"agent_id": agent_id},
                json={"knowledge_config": {"knowledge_base_ids": [kb_id]}},
            )
            assert patched.status_code == 200, patched.text
            stored = await app.state.storage.get_session(
                ACCOUNT, agent_id, session_id
            )
            assert stored is not None
            knowledge_config = stored.config.knowledge_config
            assert knowledge_config is not None
            assert knowledge_config.knowledge_base_ids == [kb_id]
            denied_delete = await client.request(
                "DELETE", f"/v1/kb/{kb_id}", json={"confirm": False}
            )
            assert denied_delete.status_code == 422
            assert denied_delete.json()["detail"]["code"] == KB_CONFIRM_REQUIRED
            deleted = await client.request(
                "DELETE", f"/v1/kb/{kb_id}", json={"confirm": True}
            )
            assert deleted.status_code == 200, deleted.text
            assert deleted.json() == {"kb_id": kb_id, "removed_docs": 1}
        async with httpx.AsyncClient(
            transport=transport, base_url="http://kernel", trust_env=False
        ) as anonymous:
            denied = await anonymous.get("/v1/kb")
            assert denied.status_code == 401, "票据门"


async def test_create_import_search_kb_with_local_embedding_tier(
    tmp_path: Path, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    import sys
    from types import ModuleType, SimpleNamespace
    from typing import Any

    from tests.support.knowledge_fake_cloud import vector_of
    from uwork_kernel.model import config as model_config
    from uwork_kernel.model import custom as custom_models
    from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore

    fake_clients: list[Any] = []

    class FakeOllamaClient:
        def __init__(self, host: str | None = None) -> None:
            self.host = host
            self._client = SimpleNamespace(base_url=host or "http://localhost:11434")

        async def embed(self, **kwargs: Any) -> Any:
            dimensions = int(kwargs["dimensions"])
            embeddings = [vector_of(str(item), dimensions) for item in kwargs["input"]]
            return SimpleNamespace(
                embeddings=embeddings, prompt_eval_count=len(kwargs["input"])
            )

    def fake_async_client(host: str | None = None) -> FakeOllamaClient:
        client = FakeOllamaClient(host)
        fake_clients.append(client)
        return client

    fake_ollama = ModuleType("ollama")
    fake_ollama.AsyncClient = fake_async_client  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ollama", fake_ollama)
    monkeypatch.setattr(model_config, "ollama_available", lambda: True)

    async with official_kb_stack(tmp_path, cloud) as stack:
        store = CustomModelStore(stack.platform_db)
        monkeypatch.setattr(custom_models, "_STORE", store)
        monkeypatch.setattr(custom_models, "_SECRETS", CustomModelSecretStore())
        row = store.create(
            label="本地向量",
            provider="custom",
            protocol="openai",
            base_url="http://127.0.0.1:11434",
            upstream_model="nomic-embed-text",
            context_size=8192,
            supports_thinking=False,
            credential_id="cred-local-kb-1",
            purpose="embedding",
            dimensions=8,
        )
        cloud.defaults["memory_model_id"] = None
        cloud.defaults["embedding_model_id"] = f"byok:{row.id}"

        meta = await stack.service.create_kb("本地档库")
        assert meta.embedding_model == f"byok:{row.id}"
        assert meta.dimensions == 8
        record = await stack.storage.get_knowledge_base(stack.account, meta.kb_id)
        assert record is not None
        cfg = record.data.embedding_model_config
        assert cfg.type == "ollama_credential"
        assert cfg.model == "nomic-embed-text"
        assert cfg.dimensions == 8
        credential = await stack.storage.get_credential(stack.account, cfg.credential_id)
        assert credential is not None
        assert credential.data.get("type") == "ollama_credential"
        assert credential.data.get("host") == "http://127.0.0.1:11434"

        doc = write_import_file(tmp_path, "本地.md", "本地档检索素材 AlphaLocal。" * 100)
        runs = await stack.service.import_docs(meta.kb_id, [doc])
        settled = await wait_docs(stack.service, meta.kb_id, [runs[0]["doc_id"]])
        assert settled[0]["state"] == "ready", settled[0]["error_detail"]
        assert cloud.embedding_snapshot() == []
        assert fake_clients and fake_clients[0].host == "http://127.0.0.1:11434"
        hits = await stack.service.search(meta.kb_id, "AlphaLocal")
        assert hits, "本地档检索命中"
        assert cloud.embedding_snapshot() == [], "本地档不经网关"
        assert stack.aux.opened == [], "本地档不建辅助轮"

        store.delete(row.id)
        with pytest.raises(KbError) as search_exc:
            await stack.service.search(meta.kb_id, "AlphaLocal")
        assert search_exc.value.code == KB_EMBEDDING_UNAVAILABLE
        with pytest.raises(KbError) as import_exc:
            await stack.service.import_docs(
                meta.kb_id, [write_import_file(tmp_path, "x.md", "x")]
            )
        assert import_exc.value.code == KB_EMBEDDING_UNAVAILABLE
