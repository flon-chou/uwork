"""知识库简介自动生成判据（§8.19.2 保留件 7；US-CLI-75）。

库简介为空时按文档名生成并写回；已有简介不覆盖；自定义模型不建辅助轮；
任何失败静默不写、不阻断导入。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from typing import Any

import pytest

from uwork_kernel.knowledge import description as description_module
from uwork_kernel.knowledge.description import (
    MAX_DESCRIPTION_CHARS,
    KbDescriptionGenerator,
    _clean,
)
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError

ACCOUNT = "qz4m2xk7ab3c"
KB_ID = "kb-1"
SPACE_ID = "spaaaaaaaaaa01"


class _Storage:
    def __init__(
        self,
        descriptions: list[str],
        filenames: list[str] | None = None,
        statuses: list[str] | None = None,
    ) -> None:
        self._descriptions = descriptions
        self._filenames = filenames or []
        self._statuses = statuses or []
        self.reads = 0

    async def list_knowledge_documents(self, account_id: str, kb_id: str) -> list[Any]:
        assert account_id == ACCOUNT
        assert kb_id == KB_ID
        if self._statuses:
            status = self._statuses.pop(0)
            return [
                SimpleNamespace(
                    data=SimpleNamespace(filename=name), status=status
                )
                for name in self._filenames
            ]
        return [
            SimpleNamespace(
                data=SimpleNamespace(filename=name), status="ready"
            )
            for name in self._filenames
        ]

    async def get_knowledge_base(self, account_id: str, kb_id: str) -> Any:
        assert account_id == ACCOUNT
        assert kb_id == KB_ID
        index = min(self.reads, len(self._descriptions) - 1)
        self.reads += 1
        return SimpleNamespace(
            data=SimpleNamespace(name="库", description=self._descriptions[index])
        )


class _KbApi:
    def __init__(self) -> None:
        self.updates: list[dict[str, str]] = []

    async def update_knowledge_base(
        self, kb_id: str, payload: dict[str, str]
    ) -> dict[str, Any]:
        self.updates.append({"kb_id": kb_id, **payload})
        return {"id": kb_id, **payload}


class _Model:
    def __init__(self, text: str = "", error: Exception | None = None) -> None:
        self.text = text
        self.error = error
        self.reply_hint = "unattributed"
        self.calls = 0
        self.messages: list[Any] = []

    async def __call__(self, messages: list[Any], **_kwargs: Any) -> Any:
        self.calls += 1
        self.messages = messages
        if self.error is not None:
            raise self.error
        return SimpleNamespace(content=[{"type": "text", "text": self.text}])


class _AccountModels:
    def __init__(self, model: _Model, model_id: str = "platform-chat") -> None:
        self.model = model
        self.model_id = model_id

    async def resolve_chat_model(self, *, stream: bool = True) -> tuple[_Model, str]:
        assert stream is False
        return self.model, self.model_id


class _AuxRound:
    def __init__(self, failures: int = 0) -> None:
        self.opened: list[tuple[str, str]] = []
        self._failures = failures

    @asynccontextmanager
    async def open(self, *, space_id: str, model_id: str) -> AsyncIterator[str]:
        self.opened.append((space_id, model_id))
        if self._failures > 0:
            self._failures -= 1
            raise AuxiliaryRoundError(
                "BILLING_CONCURRENCY_LIMIT", "并发名额已满，辅助轮未启动"
            )
        yield "aux_aaaaaaaaaaaa"


def _generator(
    storage: _Storage,
    kb_api: _KbApi,
    models: _AccountModels,
    aux: _AuxRound,
) -> KbDescriptionGenerator:
    return KbDescriptionGenerator(
        account_id=ACCOUNT,
        account_models=models,
        aux_round=aux,
        kb_api=kb_api,
        storage=storage,
        space_id_of=lambda: SPACE_ID,
    )


async def test_generates_and_writes_back_when_description_empty() -> None:
    storage, kb_api, aux = _Storage([""]), _KbApi(), _AuxRound()
    model = _Model("收录政务通知与批复")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf", "批复.docx"])

    assert aux.opened == [(SPACE_ID, "platform-chat")]
    assert model.reply_hint == "aux_aaaaaaaaaaaa"
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "收录政务通知与批复"}]
    prompt = model.messages[0].content[0].text
    assert "通知.pdf" in prompt and "批复.docx" in prompt


async def test_description_covers_whole_library() -> None:
    storage = _Storage([""], filenames=["既有档案.pdf", "通知.pdf"])
    kb_api, aux = _KbApi(), _AuxRound()
    model = _Model("收录政务通知与既有档案")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["批复.docx"])

    prompt = model.messages[0].content[0].text
    assert "既有档案.pdf" in prompt
    assert "通知.pdf" in prompt
    assert "批复.docx" in prompt


async def test_keeps_existing_description() -> None:
    storage, kb_api, aux = _Storage(["用户手写简介"]), _KbApi(), _AuxRound()
    model = _Model("模型生成")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert model.calls == 0
    assert aux.opened == []
    assert kb_api.updates == []


async def test_skips_custom_model_without_auxiliary_round() -> None:
    storage, kb_api, aux = _Storage([""]), _KbApi(), _AuxRound()
    model = _Model("模型生成")
    models = _AccountModels(model, model_id="byok:row-1")
    generator = _generator(storage, kb_api, models, aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert model.calls == 0
    assert aux.opened == []
    assert kb_api.updates == []


async def test_silent_on_model_failure() -> None:
    storage, kb_api, aux = _Storage([""]), _KbApi(), _AuxRound()
    model = _Model(error=RuntimeError("网关不可用"))
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert kb_api.updates == []


async def test_does_not_overwrite_description_written_during_generation() -> None:
    storage, kb_api, aux = _Storage(["", "用户随后手写"]), _KbApi(), _AuxRound()
    model = _Model("模型生成")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert model.calls == 1
    assert kb_api.updates == []


async def test_schedule_returns_without_waiting() -> None:
    storage, kb_api, aux = _Storage([""]), _KbApi(), _AuxRound()
    model = _Model("收录政务通知")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    generator.schedule(KB_ID, ["通知.pdf"])
    await asyncio.gather(*generator._tasks)

    assert kb_api.updates == [{"kb_id": KB_ID, "description": "收录政务通知"}]


def test_schedule_ignores_empty_filename_list() -> None:
    storage, kb_api, aux = _Storage([""]), _KbApi(), _AuxRound()
    generator = _generator(storage, kb_api, _AccountModels(_Model()), aux)

    generator.schedule(KB_ID, [])

    assert generator._tasks == set()


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("\n\n「收录通知与批复」\n补充说明", "收录通知与批复"),
        ('"收录通知"', "收录通知"),
        ("   ", ""),
    ],
)
def test_clean_takes_first_meaningful_line(raw: str, expected: str) -> None:
    assert _clean(raw) == expected


def test_clean_truncates_to_ui_limit() -> None:
    assert len(_clean("字" * (MAX_DESCRIPTION_CHARS + 50))) == MAX_DESCRIPTION_CHARS


async def test_waits_for_documents_before_opening_round(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(description_module, "_SETTLE_POLL_SECONDS", 0.01)
    storage = _Storage([""], filenames=["通知.pdf"], statuses=["indexing", "ready"])
    kb_api, aux = _KbApi(), _AuxRound()
    model = _Model("收录政务通知")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert len(aux.opened) == 1
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "收录政务通知"}]


async def test_retries_when_concurrency_slot_is_busy(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(description_module, "_RETRY_DELAY_SECONDS", 0.01)
    storage, kb_api = _Storage([""]), _KbApi()
    aux = _AuxRound(failures=1)
    model = _Model("收录政务通知")
    generator = _generator(storage, kb_api, _AccountModels(model), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert len(aux.opened) == 2
    assert kb_api.updates == [{"kb_id": KB_ID, "description": "收录政务通知"}]


async def test_gives_up_after_retry_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(description_module, "_RETRY_DELAY_SECONDS", 0.01)
    storage, kb_api = _Storage([""]), _KbApi()
    aux = _AuxRound(failures=5)
    generator = _generator(storage, kb_api, _AccountModels(_Model()), aux)

    await generator._run(KB_ID, ["通知.pdf"])

    assert len(aux.opened) == 3
    assert kb_api.updates == []
