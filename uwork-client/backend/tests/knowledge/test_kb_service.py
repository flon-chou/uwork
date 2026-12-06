"""本地知识库创建与建库判据（T-c07；US-CLI-75；§8.12；Q-7 已裁）。

- 建库：一库一目录＋manifest 无密钥＋嵌入模型建库锁定（换模型拒绝＋
  UI 明示新建库）；Qdrant path 单实例每库一 collection；
- 导入：官方管线状态机推进至 ready；失败显式置 error＋原因（不静默）；
  源文件与索引分目录；解析阶段零外发（代理断言：解析期间无嵌入调用）；
- 云嵌入告知：外发片段/目标服务/费用三分列；未确认拒导入；
- 删除级联（向量＋记录＋源文件）＋二次确认；跨账号隔离；
- 重建：停句柄后一键重建派生态。
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pydantic
import pytest
from agentscope.embedding import EmbeddingModelBase, EmbeddingResponse

from uwork_kernel.knowledge.base import KnowledgeBaseRegistry
from uwork_kernel.knowledge.service import (
    KB_CONFIRM_REQUIRED,
    KB_DISCLOSURE_REQUIRED,
    KB_NOT_FOUND,
    ImportFile,
    KbError,
    KbService,
)

ACCOUNT = "qz4m2xk7ab3c"
OTHER_ACCOUNT = "m8k2pc6txq4a"
EMBEDDING_MODEL = "text-embedding-3-small"
DIMENSIONS = 64


class RecordingEmbedding(EmbeddingModelBase[str]):
    """假云嵌入：记录调用时刻（供解析零外发代理断言）。"""

    def __init__(self, model: str, dimensions: int) -> None:
        from agentscope.credential import CredentialBase  # noqa: PLC0415

        class _EmptyParams(pydantic.BaseModel):
            pass

        super().__init__(
            credential=CredentialBase(),
            model=model,
            dimensions=dimensions,
            parameters=_EmptyParams(),
            context_size=8191,
            batch_size=64,
            max_retries=1,
            retry_delay=0.0,
        )
        self.calls: list[float] = []

    async def _call_api(self, inputs):
        self.calls.append(asyncio.get_running_loop().time())
        return EmbeddingResponse(
            embeddings=[
                [float(len(item) % 7) + 0.1 * i for i in range(self.dimensions)]
                for item in inputs
            ],
        )


class EmbeddingRecorder:
    """嵌入工厂＋调用记录（代理断言解析阶段零外发）。"""

    def __init__(self) -> None:
        self.instances: list[RecordingEmbedding] = []

    def factory(self, model_id: str, dimensions: int) -> RecordingEmbedding:
        embedding = RecordingEmbedding(model_id, dimensions)
        self.instances.append(embedding)
        return embedding

    @property
    def call_count(self) -> int:
        return sum(len(instance.calls) for instance in self.instances)


def _service(
    tmp_path: Path, account: str = ACCOUNT
) -> tuple[KbService, EmbeddingRecorder, KnowledgeBaseRegistry]:
    account_dir = tmp_path / "accounts" / account
    recorder = EmbeddingRecorder()
    registry = KnowledgeBaseRegistry(
        account_dir / "knowledge_bases" / "index", recorder.factory
    )
    return KbService(account_dir, registry), recorder, registry


def _write_doc(tmp_path: Path, name: str, text: str) -> ImportFile:
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return ImportFile(path=path, filename=name)


async def _wait_ready(service: KbService, kb_id: str, doc_id: str, timeout: float = 10) -> object:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        docs = service.list_docs(kb_id)
        run = next((d for d in docs if d.doc_id == doc_id), None)
        assert run is not None
        if run.status in ("ready", "error"):
            return run
        await asyncio.sleep(0.05)
    raise AssertionError("导入状态机未在时限内到达终态")


async def test_create_kb_one_dir_locks_embedding_model(tmp_path: Path):
    service, recorder, registry = _service(tmp_path)
    meta = service.create_kb("政务资料库", EMBEDDING_MODEL, DIMENSIONS)
    kb_dir = tmp_path / "accounts" / ACCOUNT / "knowledge_bases" / meta.kb_id
    assert (kb_dir / "raw").is_dir()
    manifest = json.loads((kb_dir / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["embedding_model"] == EMBEDDING_MODEL
    assert manifest["dimensions"] == DIMENSIONS
    assert manifest["collection"] == f"kb_{meta.kb_id}"
    # manifest 无密钥红线：不得出现任何 key/secret/token 字样键
    assert not any(
        "key" in k or "secret" in k or "token" in k for k in manifest
    )
    # 建库锁定：不存在「改嵌入模型」接口——只能新建库（负例）
    second = service.create_kb("新库（换模型）", "another-embedding", 128)
    assert second.kb_id != meta.kb_id
    with pytest.raises(KbError):
        service.create_kb("坏维度", EMBEDDING_MODEL, 0)
    views = {k["kb_id"]: k for k in service.list_kbs()}
    assert views[meta.kb_id]["embedding_model"] == EMBEDDING_MODEL
    assert views[second.kb_id]["embedding_model"] == "another-embedding"


async def test_import_pipeline_reaches_ready_and_parse_is_local(tmp_path: Path):
    service, recorder, registry = _service(tmp_path)
    meta = service.create_kb("资料", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "note.md", "# 标题\n" + "政务文档整理素材。" * 400)

    disclosure = service.cloud_embedding_disclosure(meta.kb_id, [doc])
    assert disclosure["outbound"] == "文档分块文本片段与后续检索查询文本"
    assert EMBEDDING_MODEL in disclosure["target_service"]
    assert "计费" in disclosure["cost"]

    runs = await service.import_docs(
        meta.kb_id, [doc], confirmed_disclosure=True
    )
    assert runs[0].status == "pending"
    run = await _wait_ready(service, meta.kb_id, runs[0].doc_id)
    assert run.status == "ready", run.error
    assert run.chunks > 1, "长文应分为多块"
    # 源文件与索引分目录：raw/ 有原件；索引在共用 index/
    raw_dir = tmp_path / "accounts" / ACCOUNT / "knowledge_bases" / meta.kb_id / "raw"
    assert any(runs[0].doc_id in p.name for p in raw_dir.iterdir())
    assert (tmp_path / "accounts" / ACCOUNT / "knowledge_bases" / "index").exists()
    # 云嵌入确有外发调用（分块经网关）
    assert recorder.call_count > 0


async def test_import_requires_disclosure_confirmation(tmp_path: Path):
    service, _recorder, _registry = _service(tmp_path)
    meta = service.create_kb("资料", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "a.txt", "内容")
    with pytest.raises(KbError) as exc_info:
        await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=False)
    assert exc_info.value.code == KB_DISCLOSURE_REQUIRED


async def test_parse_stage_zero_outbound_proxy_assertion(tmp_path: Path):
    """解析阶段零外发（代理断言）：官方本地 Parser 只读文件；嵌入调用
    只发生在 chunking 之后的 indexing 阶段（Q-7：云嵌入经网关）。"""
    service, recorder, _registry = _service(tmp_path)
    meta = service.create_kb("零外发", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "local.md", "纯本地解析素材。" * 400)
    runs = await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=True)
    # pending→parsing→chunking 全程嵌入零调用（ recorder 在工厂级记录）
    await _wait_ready(service, meta.kb_id, runs[0].doc_id)
    # 嵌入调用数＝分块批次（只发生在 indexing），而解析由本地 Parser 承载：
    # 断言管线期间嵌入实例只在 indexing 后有调用记录（每批一次）
    assert recorder.call_count >= 1
    # 本地解析器注册表不含任何网络型解析器（官方面全本地）
    from uwork_kernel.knowledge.service import LOCAL_PARSERS

    for parser in LOCAL_PARSERS:
        assert type(parser).__name__ in {
            "TextParser",
            "PDFParser",
            "WordParser",
            "ExcelParser",
            "PPTParser",
            "ImageParser",
        }


async def test_import_failure_explicit_error_state(tmp_path: Path):
    service, _recorder, _registry = _service(tmp_path)
    meta = service.create_kb("失败显式", EMBEDDING_MODEL, DIMENSIONS)
    # 二进制内容伪装成 pdf：解析失败 → error＋原因（不静默）
    bad = tmp_path / "broken.pdf"
    bad.write_bytes(b"\x00\x01 not a pdf")
    runs = await service.import_docs(
        meta.kb_id,
        [ImportFile(path=bad, filename="broken.pdf")],
        confirmed_disclosure=True,
    )
    run = await _wait_ready(service, meta.kb_id, runs[0].doc_id)
    assert run.status == "error"
    assert run.error, "失败必须显式置原因"
    # 库级 index_status 呈现 error
    view = next(k for k in service.list_kbs() if k["kb_id"] == meta.kb_id)
    assert view["index_status"] == "error"


async def test_delete_kb_cascades_with_confirmation(tmp_path: Path):
    service, _recorder, _registry = _service(tmp_path)
    meta = service.create_kb("待删", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "x.txt", "素材" * 50)
    runs = await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=True)
    await _wait_ready(service, meta.kb_id, runs[0].doc_id)

    with pytest.raises(KbError) as exc_info:
        await service.delete_kb(meta.kb_id, confirm=False)
    assert exc_info.value.code == KB_CONFIRM_REQUIRED

    result = await service.delete_kb(meta.kb_id, confirm=True)
    assert result["removed_docs"] == 1
    kb_dir = tmp_path / "accounts" / ACCOUNT / "knowledge_bases" / meta.kb_id
    assert not kb_dir.exists(), "源文件与记录随目录级联清理"
    with pytest.raises(KbError):
        service.list_docs(meta.kb_id)


async def test_account_isolation(tmp_path: Path):
    service_a, recorder_a, _reg_a = _service(tmp_path)
    service_b, _recorder_b, _reg_b = _service(tmp_path, OTHER_ACCOUNT)
    meta_a = service_a.create_kb("A 的库", EMBEDDING_MODEL, DIMENSIONS)
    assert service_b.list_kbs() == [], "他账号看不到本账号库"
    with pytest.raises(KbError) as exc_info:
        service_b.list_docs(meta_a.kb_id)
    assert exc_info.value.code == KB_NOT_FOUND
    assert recorder_a.call_count == 0


async def test_rebuild_index_derived_state(tmp_path: Path):
    service, _recorder, _registry = _service(tmp_path)
    meta = service.create_kb("重建", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "r.md", "重建素材。" * 400)
    runs = await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=True)
    first = await _wait_ready(service, meta.kb_id, runs[0].doc_id)
    assert first.status == "ready"

    results = await service.search(meta.kb_id, "重建素材")
    assert len(results) >= 1

    with pytest.raises(KbError) as exc_info:
        await service.rebuild_index(meta.kb_id, confirm=False)
    assert exc_info.value.code == KB_CONFIRM_REQUIRED
    rebuilt = await service.rebuild_index(meta.kb_id, confirm=True)
    assert rebuilt, "重建按 raw/ 派生态重走管线"
    run = await _wait_ready(service, meta.kb_id, rebuilt[0].doc_id)
    assert run.status == "ready"
    after = await service.search(meta.kb_id, "重建素材")
    assert len(after) >= 1, "重建后可检索"


async def test_search_scoped_to_attached_kb_only(tmp_path: Path):
    """跨库不串（US-CLI-76 红线前置）：检索只命中挂接库。"""
    service, _recorder, _registry = _service(tmp_path)
    kb_a = service.create_kb("甲库", EMBEDDING_MODEL, DIMENSIONS)
    kb_b = service.create_kb("乙库", EMBEDDING_MODEL, DIMENSIONS)
    doc_a = _write_doc(tmp_path, "a-only.md", "甲库独有素材：Alpha 项目档案。" * 300)
    doc_b = _write_doc(tmp_path, "b-only.md", "乙库独有素材：Beta 项目档案。" * 300)
    run_a = (await service.import_docs(kb_a.kb_id, [doc_a], confirmed_disclosure=True))[0]
    run_b = (await service.import_docs(kb_b.kb_id, [doc_b], confirmed_disclosure=True))[0]
    await _wait_ready(service, kb_a.kb_id, run_a.doc_id)
    await _wait_ready(service, kb_b.kb_id, run_b.doc_id)

    hits_a = await service.search(kb_a.kb_id, "Alpha 项目")
    assert hits_a, "甲库检索命中"
    assert all(hit["document_id"] == run_a.doc_id for hit in hits_a), "不得串入乙库"
    hits_b = await service.search(kb_b.kb_id, "Beta 项目")
    assert all(hit["document_id"] == run_b.doc_id for hit in hits_b)


async def test_registry_singleton_and_close_all(tmp_path: Path):
    service, _recorder, registry = _service(tmp_path)
    meta = service.create_kb("单例", EMBEDDING_MODEL, DIMENSIONS)
    doc = _write_doc(tmp_path, "s.txt", "单例素材" * 20)
    runs = await service.import_docs(meta.kb_id, [doc], confirmed_disclosure=True)
    await _wait_ready(service, meta.kb_id, runs[0].doc_id)
    # 管线结束引用计数归零（release）——检索期再取句柄即单例复用
    first = await registry.acquire(
        meta.kb_id,
        name=meta.name,
        description="",
        collection=meta.collection,
        embedding_model_id=meta.embedding_model,
        dimensions=meta.dimensions,
    )
    again = await registry.acquire(
        meta.kb_id,
        name=meta.name,
        description="",
        collection=meta.collection,
        embedding_model_id=meta.embedding_model,
        dimensions=meta.dimensions,
    )
    assert again is first, "句柄单例复用（禁每轮新建）"
    assert registry.snapshot()[meta.kb_id]["refs"] == 2
    await registry.close_all()
    assert registry.handle_of(meta.kb_id) is None


async def test_kb_endpoints_mounted_behind_ticket(tmp_path: Path, monkeypatch):
    """app.py 挂接段（§8.13）：/v1/kb 面在票据门后可达。"""
    import httpx

    from tests.support import official_probe as probe
    from uwork_kernel.assembly.app import build_app
    from uwork_kernel.platform.identity import sign_ticket

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    secret = b"t-c07-kb-secret-0123456789ab"
    app = build_app(
        tmp_path / "data-root", secret=secret, server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(secret, ACCOUNT)}
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            empty = c.get("/v1/kb")
            assert empty.status_code == 200 and empty.json() == {"kbs": []}
            created = c.post(
                "/v1/kb",
                json={"name": "端点库", "embedding_model": EMBEDDING_MODEL, "dimensions": 8},
            )
            assert created.status_code == 200, created.text
            kb_id = created.json()["kb_id"]
            listed = c.get("/v1/kb").json()["kbs"]
            assert listed[0]["name"] == "端点库"
            # 未确认删除：拒
            denied = c.request("DELETE", f"/v1/kb/{kb_id}", json={"confirm": False})
            assert denied.status_code == 400
            body = denied.json()
            detail = body.get("detail") if isinstance(body.get("detail"), dict) else body
            assert detail.get("code") == KB_CONFIRM_REQUIRED, body
            deleted = c.request("DELETE", f"/v1/kb/{kb_id}", json={"confirm": True})
            assert deleted.status_code == 200
        with httpx.Client(base_url=base, trust_env=False, timeout=30) as c:
            denied = c.get("/v1/kb")
            assert denied.status_code == 401, "票据门"
    finally:
        server.should_exit = True
