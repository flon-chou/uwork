"""记忆中间件装配与轮归属判据（§8.19.1 模型注入与轮归属）。"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from tests.support.memory_models import stub_memory_models, stub_models_factory
from uwork_kernel.knowledge.memory import (
    MemoryRegistry,
    build_memory_middleware_factory,
)


class _Agent:
    def __init__(self, reply_id: str = "") -> None:
        self.state = SimpleNamespace(context=[], reply_id=reply_id)
        self.model = None


def _stream(*events: Any):
    async def handler(**_kwargs: Any) -> AsyncIterator[Any]:
        for event in events:
            yield event

    return handler


async def test_acquire_injects_account_models(tmp_path: Path) -> None:
    """构造时经官方公开参数注入账号级记忆模型与向量模型（独立实例）。"""
    models = stub_memory_models()
    calls = 0

    async def factory():
        nonlocal calls
        calls += 1
        return models

    registry = MemoryRegistry(tmp_path, models_factory=factory)
    instance = await registry.acquire("spaaaaaaaaaa01")
    assert instance is not None
    assert instance._chat_model is models.chat_model  # noqa: SLF001
    assert instance._embedding_model is models.embedding_model  # noqa: SLF001
    assert calls == 1  # 单例复用不重复构造模型
    again = await registry.acquire("spaaaaaaaaaa01")
    assert again is instance
    assert calls == 1
    await registry.aclose()


async def test_reply_seeds_memory_models_reply_hint(tmp_path: Path) -> None:
    """轮归属：每轮执行上下文内由记忆中间件自行种入 reply_hint（写回归属当前轮）。"""
    registry = MemoryRegistry(tmp_path, models_factory=stub_models_factory)
    instance = await registry.acquire("spaaaaaaaaaa01")
    assert instance is not None

    events: list[Any] = []
    async for event in instance.on_reply(
        _Agent(),
        {"inputs": None},
        _stream(
            SimpleNamespace(type="REPLY_START", reply_id="reply-round-1"),
            SimpleNamespace(type="REPLY_END", finished_reason="completed"),
        ),
    ):
        events.append(event)
    assert [event.type for event in events] == ["REPLY_START", "REPLY_END"]
    assert instance._chat_model.reply_hint == "reply-round-1"  # noqa: SLF001
    assert instance._embedding_model.reply_hint == "reply-round-1"  # noqa: SLF001
    # 回复结束即释放本轮引用（注册表回零，非每轮残留引用）
    assert registry.refcount("spaaaaaaaaaa01") == 0


async def test_continuation_seeds_from_agent_state_reply_id(tmp_path: Path) -> None:
    """续接轮不发 REPLY_START：沿用官方 state.reply_id 种入轮归属。"""
    registry = MemoryRegistry(tmp_path, models_factory=stub_models_factory)
    instance = await registry.acquire("spaaaaaaaaaa01")
    assert instance is not None
    inputs = SimpleNamespace(type="USER_CONFIRM_RESULT")

    async def consume() -> None:
        async for _ in instance.on_reply(
            _Agent(reply_id="reply-continued"),
            {"inputs": inputs},
            _stream(SimpleNamespace(type="REPLY_END")),
        ):
            pass

    await consume()
    assert instance._chat_model.reply_hint == "reply-continued"  # noqa: SLF001
    assert instance._embedding_model.reply_hint == "reply-continued"  # noqa: SLF001


async def test_factory_binding_gates_assembly(tmp_path: Path) -> None:
    """装配工厂：无绑定/非 active 不装配；active 返回该空间记忆实例。"""
    registry = MemoryRegistry(tmp_path, models_factory=stub_models_factory)
    bindings: dict[str, tuple[str, str] | None] = {
        "session-ok": ("spaaaaaaaaaa01", "active"),
        "session-archived": ("spaaaaaaaaaa02", "archived"),
        "session-none": None,
    }

    async def resolve_binding(_user: str, _agent: str, session_id: str):
        return bindings.get(session_id)

    factory = build_memory_middleware_factory(resolve_binding, registry)
    mounted = await factory("u", "a", "session-ok")
    assert len(mounted) == 1
    assert mounted[0] is not None
    assert await factory("u", "a", "session-archived") == []
    assert await factory("u", "a", "session-none") == []
    await registry.aclose()


async def test_account_wiring_resolves_default_space_sessions_to_default_scope(
    tmp_path: Path,
) -> None:
    """默认空间会话→default 共享域且共享实例；自定义空间→自身；归档默认空间门禁。"""
    import sqlite3

    from tests.support.schema import create_platform_schema
    from uwork_kernel.knowledge.memory import build_account_memory_wiring
    from uwork_kernel.platform.runtime_auth import RuntimeAuthState

    account_dir = tmp_path / "qz4m2xk7ab3c"
    db = account_dir / "platform.db"
    create_platform_schema(db)
    with sqlite3.connect(db) as conn:
        for session_id, space_id in (
            ("session-default-a", "spdefault001"),
            ("session-default-b", "spdefault002"),
            ("session-normal", "spnormal0001"),
        ):
            conn.execute(
                "INSERT INTO business_space_session"
                " (session_id, workspace_id, space_id, execution_root, device_id, created_at)"
                " VALUES (?, ?, ?, ?, 'dev', '2026-12-26T00:00:00Z')",
                (session_id, f"uwdraft_{session_id}", space_id, "/tmp/root"),
            )
        conn.commit()
    spaces = {
        "spdefault001": SimpleNamespace(id="spdefault001", kind="default", status="active"),
        "spdefault002": SimpleNamespace(id="spdefault002", kind="default", status="active"),
        "spnormal0001": SimpleNamespace(id="spnormal0001", kind="normal", status="active"),
    }

    class _Manager:
        def get_space(self, space_id: str) -> Any:
            return spaces[space_id]

    registry, factory = build_account_memory_wiring(
        account_dir, _Manager(), "http://cloud.test", RuntimeAuthState("login", "gateway"),
    )
    registry._models_factory = stub_models_factory  # noqa: SLF001 —— 测试绕过云端模型解析
    first = await factory("u", "a", "session-default-a")
    second = await factory("u", "a", "session-default-b")
    assert len(first) == 1 and len(second) == 1
    assert first[0] is second[0]  # 默认对话域单例共享
    assert Path(first[0]._workspace_dir) == account_dir / "memory" / "default" / ".reme"  # noqa: SLF001
    normal = await factory("u", "a", "session-normal")
    assert len(normal) == 1 and normal[0] is not first[0]
    assert Path(normal[0]._workspace_dir) == (  # noqa: SLF001
        account_dir / "memory" / "spnormal0001" / ".reme"
    )
    # 归档默认空间：写入门禁按所属空间状态拒绝装配
    spaces["spdefault001"] = SimpleNamespace(id="spdefault001", kind="default", status="archived")
    assert await factory("u", "a", "session-default-a") == []
    await registry.aclose()


async def test_factory_degrades_with_audit_when_models_unavailable(tmp_path: Path) -> None:
    """账号级模型缺失时装配降级为空装配并写审计（不阻断整轮）。"""
    import json
    import sqlite3

    from tests.support.schema import create_platform_schema
    from uwork_kernel.knowledge.memory import MemoryAssemblyAudit

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    registry = MemoryRegistry(tmp_path)  # 未注入模型工厂
    factory = build_memory_middleware_factory(
        lambda _u, _a, _s: ("spaaaaaaaaaa01", "active"),
        registry,
        audit=MemoryAssemblyAudit(db),
    )
    assert await factory("u", "a", "session-1") == []
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox"
        ).fetchone()
    assert row is not None
    assert row[0] == "memory.assembly_degraded"
    payload = json.loads(row[1])
    assert payload == {
        "reason": "model_unavailable",
        "error_class": "ModelConfigUnavailable",
        "space_id": "spaaaaaaaaaa01",
        "session_id": "session-1",
    }

