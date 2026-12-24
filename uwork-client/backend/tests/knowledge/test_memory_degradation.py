"""记忆装配降级与审计判据（§8.19.1；ADR-036；US-CLI-102）。

- 会话轮装配：账号级记忆模型或向量模型不可用（四类原因）→ 记忆中间件降级为
  空装配，不阻断整轮装配、不发产品事件、不做界面提示；
- 每次降级经 ``AuditWriter`` 写一条 ``memory.assembly_degraded``（载荷仅
  ``reason``/``error_class``/``space_id``/``session_id``，零正文）；
- 主动操作（记忆整理、重建索引）与注册表直调仍显式失败（错误码不变）。
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from tests.support.memory_models import stub_models_factory
from tests.support.schema import create_platform_schema
from uwork_kernel.knowledge.memory import (
    MEMORY_ASSEMBLY_DEGRADED_EVENT,
    MemoryAssemblyAudit,
    MemoryRegistry,
    build_memory_middleware_factory,
)
from uwork_kernel.model.catalog import (
    REASON_DEFAULTS_UNCONFIGURED,
    REASON_DEFAULTS_UNREACHABLE,
)
from uwork_kernel.model.config import AccountMemoryModels, MemoryModels
from uwork_kernel.model.descriptor import (
    REASON_DIMENSION_MISSING,
    REASON_MODEL_UNAVAILABLE,
)
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

SPACE_ID = "spaaaaaaaaaa01"
SESSION_ID = "session-degrade-1"
EMBEDDING_MODEL = "openai/text-embedding-3-small"
DEFAULTS: dict[str, Any] = {
    "version": 3,
    "memory_model_id": "qwen3.8-flash",
    "embedding_model_id": EMBEDDING_MODEL,
    "updated_at": "2026-12-23T00:00:00Z",
}


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(
        auth, "current", RuntimeAuthState("login-token", "gw-token")
    )


def _client(
    payload: dict[str, Any] | None = None,
    *,
    catalog: list[dict[str, Any]] | None = None,
    error: Exception | None = None,
) -> AccountMemoryModels:
    def handler(request: httpx.Request) -> httpx.Response:
        if error is not None:
            raise error
        if request.url.path == "/api/v1/models":
            rows = [] if catalog is None else catalog
            return httpx.Response(200, json=rows)
        return httpx.Response(200, json=DEFAULTS if payload is None else payload)

    return AccountMemoryModels(
        "http://cloud.test",
        transport=httpx.MockTransport(handler),
        auth_state=RuntimeAuthState("login-token", "gw-token"),
    )


def _wire(
    tmp_path: Path,
    models_factory: Callable[[], Any],
) -> tuple[MemoryRegistry, Any, Path]:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    registry = MemoryRegistry(tmp_path, models_factory=models_factory)
    factory = build_memory_middleware_factory(
        lambda _u, _a, _s: (SPACE_ID, "active"),
        registry,
        audit=MemoryAssemblyAudit(db),
    )
    return registry, factory, db


def _audit_rows(db: Path) -> list[tuple[str, dict[str, Any]]]:
    with sqlite3.connect(db) as conn:
        rows = conn.execute(
            "SELECT event_type, payload_json FROM business_audit_outbox"
            " ORDER BY chain_index"
        ).fetchall()
    return [(str(event), json.loads(payload)) for event, payload in rows]


CASES: list[tuple[Callable[[], AccountMemoryModels], str]] = [
    (
        lambda: _client(payload={**DEFAULTS, "memory_model_id": None}),
        REASON_DEFAULTS_UNCONFIGURED,
    ),
    (
        lambda: _client(error=httpx.ConnectError("unreachable")),
        REASON_DEFAULTS_UNREACHABLE,
    ),
    (
        lambda: _client(
            catalog=[
                {
                    "model_id": EMBEDDING_MODEL,
                    "is_available": False,
                    "model_purpose": "embedding",
                    "billing_profile": "embedding_input",
                    "embedding_dimensions": 1536,
                    "embedding_dimension_options": [1536],
                    "embedding_dimension_default": 1536,
                }
            ]
        ),
        REASON_MODEL_UNAVAILABLE,
    ),
    (
        lambda: _client(
            catalog=[
                {
                    "model_id": EMBEDDING_MODEL,
                    "is_available": True,
                    "model_purpose": "embedding",
                    "billing_profile": "embedding_input",
                    "embedding_dimensions": None,
                    "embedding_dimension_options": [1536],
                    "embedding_dimension_default": 1536,
                }
            ]
        ),
        REASON_DIMENSION_MISSING,
    ),
]


@pytest.mark.parametrize(
    ("client_factory", "expected_reason"),
    CASES,
    ids=[case[1] for case in CASES],
)
async def test_assembly_degrades_to_empty_with_zero_body_audit(
    tmp_path: Path,
    client_factory: Callable[[], AccountMemoryModels],
    expected_reason: str,
) -> None:
    """四类原因均降级为空装配并写审计（载荷仅元数据、零正文）。"""
    registry, factory, db = _wire(tmp_path, client_factory().resolve)
    assert await factory("user-1", "agent-1", SESSION_ID) == []
    # 未装配记忆实例、不写回（注册表无残留）
    assert registry.refcount(SPACE_ID) == 0

    rows = _audit_rows(db)
    assert len(rows) == 1
    event, payload = rows[0]
    assert event == MEMORY_ASSEMBLY_DEGRADED_EVENT
    assert set(payload) == {"reason", "error_class", "space_id", "session_id"}
    assert payload == {
        "reason": expected_reason,
        "error_class": "ModelConfigUnavailable",
        "space_id": SPACE_ID,
        "session_id": SESSION_ID,
    }


async def test_each_degraded_round_appends_one_audit_event(tmp_path: Path) -> None:
    client = _client(payload={**DEFAULTS, "memory_model_id": None})
    registry, factory, db = _wire(tmp_path, client.resolve)
    assert await factory("user-1", "agent-1", "session-1") == []
    assert await factory("user-1", "agent-1", "session-2") == []
    rows = _audit_rows(db)
    assert len(rows) == 2
    assert [payload["session_id"] for _, payload in rows] == ["session-1", "session-2"]
    assert [payload["reason"] for _, payload in rows] == [
        REASON_DEFAULTS_UNCONFIGURED,
        REASON_DEFAULTS_UNCONFIGURED,
    ]


async def test_healthy_models_assemble_memory_without_audit(tmp_path: Path) -> None:
    registry, factory, db = _wire(tmp_path, stub_models_factory)
    mounted = await factory("user-1", "agent-1", SESSION_ID)
    assert len(mounted) == 1
    assert _audit_rows(db) == []
    await registry.aclose()


async def test_agent_middleware_assembly_continues_when_memory_degrades(
    tmp_path: Path,
) -> None:
    """会话不阻断：记忆降级为空时整轮中间件链照常装配（不发产品事件）。"""
    from uwork_kernel.assembly.middlewares import (
        AgentMiddlewareDeps,
        build_agent_middlewares_factory,
    )

    client = _client(payload={**DEFAULTS, "memory_model_id": None})
    _registry, memory_factory, db = _wire(tmp_path, client.resolve)
    sentinel = object()

    async def stub_factory(*_args: Any, **_kwargs: Any) -> list[Any]:
        return [sentinel]

    async def attachment_policy(*_args: Any, **_kwargs: Any) -> list[Any]:
        return [sentinel]

    assembly = build_agent_middlewares_factory(
        AgentMiddlewareDeps(
            round_timing_factory=stub_factory,
            prompt_factory=stub_factory,
            billing_factory=stub_factory,
            connector_round_factory=None,
            capability_round_factory=None,
            attachment_policy=attachment_policy,
            policy_factory=stub_factory,
            preference_factory=stub_factory,
            guard_factory=stub_factory,
            rag_factory=stub_factory,
            memory_factory=memory_factory,
        )
    )
    middlewares = await assembly("user-1", "agent-1", SESSION_ID, workspace=None)
    assert len(middlewares) == 8
    assert all(item is sentinel for item in middlewares)
    rows = _audit_rows(db)
    assert len(rows) == 1
    assert rows[0][1]["reason"] == REASON_DEFAULTS_UNCONFIGURED
    assert rows[0][1]["session_id"] == SESSION_ID


async def test_registry_acquire_still_raises_for_active_operations(tmp_path: Path) -> None:
    """主动操作走注册表态显式失败：注册表直调仍抛 MEMORY_MODEL_REQUIRED。"""
    from uwork_kernel.model.config import ModelConfigUnavailable

    registry = MemoryRegistry(tmp_path)
    with pytest.raises(ModelConfigUnavailable) as exc:
        await registry.acquire(SPACE_ID)
    assert exc.value.code == "MEMORY_MODEL_REQUIRED"


async def test_non_model_resolution_exception_falls_back_to_model_unavailable(
    tmp_path: Path,
) -> None:
    """模型工厂抛出任意异常时同样降级（原因归 model_unavailable、记异常类名）。"""

    async def boom() -> MemoryModels:
        raise RuntimeError("memory factory exploded")

    _registry, factory, db = _wire(tmp_path, boom)
    assert await factory("user-1", "agent-1", SESSION_ID) == []
    rows = _audit_rows(db)
    assert len(rows) == 1
    assert rows[0][1] == {
        "reason": REASON_MODEL_UNAVAILABLE,
        "error_class": "RuntimeError",
        "space_id": SPACE_ID,
        "session_id": SESSION_ID,
    }
