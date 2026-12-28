"""文档摘要与库简介自动维护判据（US-CLI-208；§8.19.2 保留件 7；ADR-040）。

- 文档 ready 后生成一句摘要（≤100 字）落本地表；无文字视图（图片/扫描件）跳过；
- 库简介（≤200 字）按全部文档摘要汇总并经官方 PATCH 写回，无摘要时清空；
- 平台记忆模型走辅助轮，自定义模型不建轮直调；失败静默不写、不阻断；
- 导出入库真实链路：导入→摘要→简介→删文档清摘要与简介。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests.support.knowledge_fake_cloud import FakeCloud
from tests.support.knowledge_stack import official_kb_stack, wait_docs, write_import_file
from uwork_kernel.knowledge import summary as summary_module
from uwork_kernel.knowledge.summary import (
    DOC_SUMMARY_MAX_CHARS,
    KbSummaryService,
    clean_line,
    response_text,
    summary_input_limit,
)
from uwork_kernel.knowledge.textview import mime_of, text_view_text
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError

ACCOUNT = "qz4m2xk7ab3c"
KB_ID = "kb-1"
SPACE_ID = "spaaaaaaaaaa01"


@pytest.fixture()
def cloud() -> FakeCloud:
    server = FakeCloud().start()
    try:
        yield server
    finally:
        server.stop()


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth
    from uwork_kernel.platform.runtime_auth import RuntimeAuthState

    monkeypatch.setattr(auth, "current", RuntimeAuthState("login-token", "gateway-token"))


class _LocalStore:
    def __init__(self) -> None:
        self.rows: dict[tuple[str, str], str] = {}

    def list_summaries(self, kb_id: str) -> dict[str, str]:
        return {doc: text for (kb, doc), text in self.rows.items() if kb == kb_id}

    def get_summary(self, kb_id: str, doc_id: str) -> str | None:
        return self.rows.get((kb_id, doc_id))

    def put_summary(self, kb_id: str, doc_id: str, summary: str) -> None:
        self.rows[(kb_id, doc_id)] = summary

    def delete_summary(self, kb_id: str, doc_id: str) -> None:
        self.rows.pop((kb_id, doc_id), None)


class _BlobStore:
    def __init__(self, payloads: dict[str, bytes]) -> None:
        self._payloads = payloads

    @asynccontextmanager
    async def open(self, blob_uri: str) -> AsyncIterator[Any]:
        data = self._payloads[blob_uri]

        class _Handle:
            def __init__(self) -> None:
                self._sent = False

            async def read(self, _size: int) -> bytes:
                if self._sent:
                    return b""
                self._sent = True
                return data

        yield _Handle()


class _Storage:
    def __init__(
        self,
        docs: list[Any],
        description: str = "",
    ) -> None:
        self.docs = docs
        self.description = description

    async def get_knowledge_base(self, account_id: str, kb_id: str) -> Any:
        assert account_id == ACCOUNT
        assert kb_id == KB_ID
        return SimpleNamespace(
            data=SimpleNamespace(name="库", description=self.description)
        )

    async def list_knowledge_documents(self, account_id: str, kb_id: str) -> list[Any]:
        assert account_id == ACCOUNT
        assert kb_id == KB_ID
        return self.docs


class _KbApi:
    def __init__(self) -> None:
        self.updates: list[dict[str, str]] = []

    async def update_knowledge_base(
        self, kb_id: str, payload: dict[str, str]
    ) -> dict[str, Any]:
        self.updates.append({"kb_id": kb_id, **payload})
        return {"id": kb_id, **payload}


class _Model:
    def __init__(
        self,
        texts: list[str] | None = None,
        error: Exception | None = None,
    ) -> None:
        self.texts = list(texts or [])
        self.error = error
        self.reply_hint = "unattributed"
        self.calls = 0
        self.prompts: list[str] = []

    async def __call__(self, messages: list[Any], **_kwargs: Any) -> Any:
        self.calls += 1
        self.prompts.append(messages[0].content[0].text)
        if self.error is not None:
            raise self.error
        text = self.texts[min(self.calls - 1, len(self.texts) - 1)] if self.texts else ""
        return SimpleNamespace(content=[{"type": "text", "text": text}])


class _AccountModels:
    def __init__(self, model: _Model, model_id: str = "platform-chat") -> None:
        self.model = model
        self.model_id = model_id

    async def resolve_chat_model(self, *, stream: bool = True) -> tuple[_Model, str]:
        assert stream is False
        return self.model, self.model_id


class _AuxRound:
    def __init__(
        self, failures: int = 0, code: str = "BILLING_PRECHECK_REQUIRED"
    ) -> None:
        self.opened: list[tuple[str, str]] = []
        self._failures = failures
        self._code = code

    @asynccontextmanager
    async def open(self, *, space_id: str, model_id: str) -> AsyncIterator[str]:
        self.opened.append((space_id, model_id))
        if self._failures > 0:
            self._failures -= 1
            raise AuxiliaryRoundError(self._code, "辅助轮未启动")
        yield "aux_aaaaaaaaaaaa"


def _doc(
    doc_id: str,
    filename: str = "通知.md",
    content_type: str = "text/markdown",
    status: str = "ready",
) -> Any:
    return SimpleNamespace(
        id=doc_id,
        status=status,
        data=SimpleNamespace(
            filename=filename,
            content_type=content_type,
            blob_uri=f"local://kb/{KB_ID}/{doc_id}",
        ),
    )


def _service(
    *,
    docs: list[Any],
    payloads: dict[str, bytes],
    description: str = "",
    model: _Model,
    model_id: str = "platform-chat",
    aux: _AuxRound | None = None,
    local: _LocalStore | None = None,
) -> tuple[KbSummaryService, _Storage, _KbApi, _LocalStore, _AuxRound]:
    storage = _Storage(docs, description=description)
    kb_api = _KbApi()
    local_store = local or _LocalStore()
    aux_round = aux or _AuxRound()
    service = KbSummaryService(
        account_id=ACCOUNT,
        storage=storage,
        local_store=local_store,  # type: ignore[arg-type]
        blob_store=_BlobStore(payloads),
        kb_api=kb_api,
        account_models=_AccountModels(model, model_id=model_id),
        aux_round=aux_round,
        space_id_of=lambda: SPACE_ID,
    )
    return service, storage, kb_api, local_store, aux_round


def test_summary_input_limit_derives_from_context_window() -> None:
    assert summary_input_limit(None) == summary_module.SUMMARY_INPUT_MAX_CHARS
    assert summary_input_limit(100_000) == summary_module.SUMMARY_INPUT_MAX_CHARS
    assert summary_input_limit(1024) == 512
    assert summary_input_limit(0) == summary_module.SUMMARY_INPUT_MAX_CHARS


@pytest.mark.parametrize(
    ("raw", "limit", "expected"),
    [
        ("\n\n「这是文档摘要」\n补充", 100, "这是文档摘要"),
        ('"摘要内容"', 100, "摘要内容"),
        ("   ", 100, ""),
        ("字" * 200, DOC_SUMMARY_MAX_CHARS, "字" * DOC_SUMMARY_MAX_CHARS),
    ],
)
def test_clean_line_strips_and_truncates(raw: str, limit: int, expected: str) -> None:
    assert clean_line(raw, limit) == expected


def test_response_text_reads_dict_and_object_blocks() -> None:
    response = SimpleNamespace(
        content=[{"text": "甲"}, SimpleNamespace(text="乙"), SimpleNamespace(image="x")]
    )
    assert response_text(response) == "甲乙"
    assert response_text(SimpleNamespace(content=None)) == ""


def test_mime_of_prefers_content_type_then_filename() -> None:
    assert mime_of("text/markdown; charset=utf-8", "a.bin") == "text/markdown"
    assert mime_of(None, "a.md") == "text/markdown"


async def test_platform_model_summarizes_and_writes_description_back() -> None:
    docs = [_doc("doc-1")]
    model = _Model(["收录政务通知与批复", "本库收录政务通知与批复"])
    service, _storage, kb_api, local, aux = _service(
        docs=docs,
        payloads={"local://kb/kb-1/doc-1": "通知正文内容".encode()},
        model=model,
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert local.list_summaries(KB_ID) == {"doc-1": "收录政务通知与批复"}
    assert aux.opened == [(SPACE_ID, "platform-chat")], "摘要与简介共用同一辅助轮"
    assert model.reply_hint == "aux_aaaaaaaaaaaa"
    assert kb_api.updates == [
        {"kb_id": KB_ID, "description": "本库收录政务通知与批复"}
    ]
    assert "通知正文内容" in model.prompts[0]
    assert "收录政务通知与批复" in model.prompts[1]


async def test_custom_model_calls_directly_without_auxiliary_round() -> None:
    model = _Model(["文档摘要", "库简介"])
    service, _storage, kb_api, local, aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
        model_id="byok:row-1",
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert aux.opened == []
    assert model.calls == 2
    assert model.reply_hint == "unattributed"
    assert local.list_summaries(KB_ID) == {"doc-1": "文档摘要"}
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "库简介"}]


async def test_skips_no_text_view_document_without_error() -> None:
    model = _Model(["不应调用"])
    service, _storage, kb_api, local, aux = _service(
        docs=[_doc("doc-1", filename="scan.png", content_type="image/png")],
        payloads={"local://kb/kb-1/doc-1": b"\x89PNG\r\n"},
        model=model,
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert model.calls == 0
    assert local.list_summaries(KB_ID) == {}
    assert kb_api.updates == []
    assert aux.opened == []


async def test_model_failure_silent_keeps_existing_description() -> None:
    model = _Model(error=RuntimeError("网关不可用"))
    service, storage, kb_api, local, _aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        description="既有简介",
        model=model,
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert local.list_summaries(KB_ID) == {}
    assert kb_api.updates == []
    assert storage.description == "既有简介"


async def test_recomputes_description_from_all_doc_summaries() -> None:
    docs = [_doc("doc-1", "甲.md"), _doc("doc-2", "乙.md")]
    local = _LocalStore()
    local.put_summary(KB_ID, "doc-1", "甲文档摘要")
    local.put_summary(KB_ID, "doc-2", "乙文档摘要")
    model = _Model(["本库收录甲文档与乙文档"])
    service, _storage, kb_api, _local, _aux = _service(
        docs=docs,
        payloads={},
        description="",
        model=model,
        local=local,
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert "甲文档摘要" in model.prompts[0]
    assert "乙文档摘要" in model.prompts[0]
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "本库收录甲文档与乙文档"}]


async def test_clears_description_when_no_summaries_remain() -> None:
    local = _LocalStore()
    local.put_summary(KB_ID, "orphan-doc", "旧摘要")
    model = _Model(["不应调用"])
    service, _storage, kb_api, local, aux = _service(
        docs=[],
        payloads={},
        description="旧简介",
        model=model,
        local=local,
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert local.list_summaries(KB_ID) == {}
    assert kb_api.updates == [{"kb_id": KB_ID, "description": ""}]
    assert model.calls == 0 and aux.opened == []


async def test_auxiliary_round_rejection_retries_then_stays_silent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        summary_module, "_RETRY_DELAYS_SECONDS", (0.01, 0.01, 0.01, 0.01)
    )
    model = _Model(["摘要"])
    service, _storage, kb_api, local, aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
        aux=_AuxRound(failures=5),
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert len(aux.opened) == 5, "首次＋4 次退避重试"
    assert model.calls == 0
    assert local.list_summaries(KB_ID) == {}
    assert kb_api.updates == []


async def test_auxiliary_rejection_recovers_once_precheck_available(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summary_module, "_RETRY_DELAYS_SECONDS", (0.01, 0.01))
    model = _Model(["摘要", "简介"])
    service, _storage, kb_api, local, aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
        aux=_AuxRound(failures=2),
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert len(aux.opened) == 3
    assert model.calls == 2, "预检恢复后摘要与简介在同一轮内补齐"
    assert local.list_summaries(KB_ID) == {"doc-1": "摘要"}
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "简介"}]


async def test_non_retryable_auxiliary_rejection_fails_fast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summary_module, "_RETRY_DELAYS_SECONDS", (0.01, 0.01))
    model = _Model(["摘要"])
    service, _storage, kb_api, local, aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
        aux=_AuxRound(failures=1, code="BILLING_INSUFFICIENT_CREDIT"),
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert len(aux.opened) == 1, "积分不足等非可重试拒绝不重试"
    assert model.calls == 0
    assert local.list_summaries(KB_ID) == {}
    assert kb_api.updates == []


def test_retry_budget_bounded_backoff() -> None:
    delays = summary_module._RETRY_DELAYS_SECONDS  # noqa: SLF001
    assert len(delays) == 4
    assert sum(delays) >= 60


async def test_is_pending_tracks_inflight_and_clears(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summary_module, "_DEBOUNCE_SECONDS", 0.01)
    model = _Model(["摘要", "简介"])
    service, _storage, _kb_api, _local, _aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
    )
    assert service.is_pending(KB_ID) is False
    service.schedule(KB_ID)
    assert service.is_pending(KB_ID) is True
    task = service._tasks[KB_ID]  # noqa: SLF001
    await task
    assert service.is_pending(KB_ID) is False


async def test_schedule_coalesces_multiple_triggers_into_one_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summary_module, "_DEBOUNCE_SECONDS", 0.01)
    model = _Model(["摘要", "简介"])
    service, _storage, kb_api, local, _aux = _service(
        docs=[_doc("doc-1")],
        payloads={"local://kb/kb-1/doc-1": "正文".encode()},
        model=model,
    )
    service.schedule(KB_ID)
    service.schedule(KB_ID)
    service.schedule(KB_ID)
    task = service._tasks[KB_ID]  # noqa: SLF001
    await task

    assert model.calls == 2, "批量触发收敛为一次摘要＋一次简介调用"
    assert local.list_summaries(KB_ID) == {"doc-1": "摘要"}
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "简介"}]


async def test_text_view_text_returns_none_for_image_and_decodes_markdown() -> None:
    assert await text_view_text(b"# \xe6\xa0\x87\xe9\xa2\x98", "a.md", None) == "# 标题"
    assert await text_view_text(b"\xff\xfe", "a.txt", "text/plain") is None
    assert await text_view_text(b"\x89PNG", "a.png", "image/png") is None


async def test_import_generates_summary_and_description_then_delete_clears(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    def responder(body: dict[str, Any]) -> str:
        prompt = str(body.get("messages", [{}])[-1].get("content", ""))
        if "请用一句" in prompt:
            return "这份文档介绍了政务服务的办理流程"
        return "本库收录政务服务的办理流程文档"

    cloud.chat_text = responder
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("摘要库")
        doc = write_import_file(
            tmp_path, "通知.md", "# 政务通知\n办理流程说明。" * 100
        )
        runs = await stack.service.import_docs(
            meta.kb_id, [doc]
        )
        doc_id = runs[0]["doc_id"]
        settled = await wait_docs(stack.service, meta.kb_id, [doc_id])
        assert settled[0]["state"] == "ready"

        async def wait_summary() -> None:
            deadline = asyncio.get_running_loop().time() + 10
            while asyncio.get_running_loop().time() < deadline:
                docs = await stack.service.list_docs(meta.kb_id)
                kbs = await stack.service.list_kbs()
                if docs[0]["summary"] and kbs[0]["description"]:
                    return
                await asyncio.sleep(0.05)
            raise AssertionError("摘要或库简介未在时限内生成")

        await wait_summary()
        docs = await stack.service.list_docs(meta.kb_id)
        assert docs[0]["summary"] == "这份文档介绍了政务服务的办理流程"
        kbs = await stack.service.list_kbs()
        assert kbs[0]["description"] == "本库收录政务服务的办理流程文档"
        calls = cloud.chat_snapshot()
        assert len(calls) == 2
        assert all(
            call["headers"].get("x-uwork-reply-id") == stack.aux.reply_id
            for call in calls
        )
        assert any(
            model_id == "qwen3.8-flash" for _, model_id in stack.aux.opened
        )

        await stack.service.documents.delete_document(meta.kb_id, doc_id)

        async def wait_cleared() -> None:
            deadline = asyncio.get_running_loop().time() + 10
            while asyncio.get_running_loop().time() < deadline:
                kbs_now = await stack.service.list_kbs()
                if kbs_now[0]["description"] == "":
                    return
                await asyncio.sleep(0.05)
            raise AssertionError("删文档后库简介未清空")

        await wait_cleared()
        assert stack.service.store.list_summaries(meta.kb_id) == {}
        assert len(cloud.chat_snapshot()) == 2, "清空简介无需再调用模型"


async def test_partial_summary_write_still_recomputes_description() -> None:
    class _PartialModel(_Model):
        async def __call__(self, messages: list[Any], **_kwargs: Any) -> Any:
            self.calls += 1
            self.prompts.append(messages[0].content[0].text)
            if self.calls == 2:
                raise RuntimeError("模型调用中断")
            text = self.texts[min(self.calls - 1, len(self.texts) - 1)]
            return SimpleNamespace(content=[{"type": "text", "text": text}])

    docs = [_doc("doc-1", "甲.md"), _doc("doc-2", "乙.md")]
    payloads = {
        "local://kb/kb-1/doc-1": "甲正文".encode(),
        "local://kb/kb-1/doc-2": "乙正文".encode(),
    }
    model = _PartialModel(["甲摘要", "新简介"])
    service, _storage, kb_api, local, aux = _service(
        docs=docs, payloads=payloads, description="旧简介", model=model
    )

    await service._run_once(KB_ID)  # noqa: SLF001

    assert local.list_summaries(KB_ID) == {"doc-1": "甲摘要"}
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "新简介"}]
    assert aux.opened == [(SPACE_ID, "platform-chat")], "部分摘要失败仍在同一轮补写简介"


async def test_pending_docs_followup_reschedules_after_settle_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summary_module, "_DEBOUNCE_SECONDS", 0.0)
    monkeypatch.setattr(summary_module, "_SETTLE_POLL_SECONDS", 0.005)
    monkeypatch.setattr(summary_module, "_SETTLE_TIMEOUT_SECONDS", 0.01)
    monkeypatch.setattr(summary_module, "_SETTLE_RETRY_SECONDS", 0.02)
    docs = [_doc("doc-1", "甲.md", status="pending"), _doc("doc-2", "乙.md")]
    payloads = {
        "local://kb/kb-1/doc-1": "甲正文".encode(),
        "local://kb/kb-1/doc-2": "乙正文".encode(),
    }
    model = _Model(["摘要二", "简介一", "摘要一", "简介二"])
    service, _storage, kb_api, local, _aux = _service(
        docs=docs, payloads=payloads, model=model
    )

    service.schedule(KB_ID)
    task = service._tasks[KB_ID]  # noqa: SLF001
    for _ in range(200):
        if local.get_summary(KB_ID, "doc-2") == "摘要二":
            break
        await asyncio.sleep(0.005)
    assert local.get_summary(KB_ID, "doc-2") == "摘要二"
    docs[0].status = "ready"
    await asyncio.wait_for(task, timeout=2.0)

    assert local.list_summaries(KB_ID) == {"doc-1": "摘要一", "doc-2": "摘要二"}
    assert kb_api.updates[-1]["description"] == "简介二"


async def test_partial_delete_updates_description_from_remaining_summary(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    def responder(body: dict[str, Any]) -> str:
        prompt = str(body.get("messages", [{}])[-1].get("content", ""))
        if "请用一句" in prompt:
            return "甲文档摘要" if "甲文档内容" in prompt else "乙文档摘要"
        if "甲文档摘要" in prompt and "乙文档摘要" in prompt:
            return "同时收录甲与乙"
        return "仅收录甲文档"

    cloud.chat_text = responder
    async with official_kb_stack(tmp_path, cloud) as stack:
        meta = await stack.service.create_kb("部分删除库")
        doc_a = write_import_file(tmp_path, "甲.md", "甲文档内容" * 80)
        doc_b = write_import_file(tmp_path, "乙.md", "乙文档内容" * 80)
        runs = await stack.service.import_docs(meta.kb_id, [doc_a, doc_b])
        doc_ids = [run["doc_id"] for run in runs]
        await wait_docs(stack.service, meta.kb_id, doc_ids)

        async def wait_for(description: str) -> None:
            deadline = asyncio.get_running_loop().time() + 10
            while asyncio.get_running_loop().time() < deadline:
                kbs = await stack.service.list_kbs()
                if kbs[0]["description"] == description:
                    return
                await asyncio.sleep(0.05)
            raise AssertionError(f"库简介未更新为：{description}")

        await wait_for("同时收录甲与乙")
        await stack.service.documents.delete_document(meta.kb_id, doc_ids[1])
        await wait_for("仅收录甲文档")
        assert set(stack.service.store.list_summaries(meta.kb_id)) == {doc_ids[0]}
