"""权限档切换与 bypass 放行矩阵（2026-12-01 聊天整改轮；§8.4 末尾/§8.5 L4）。

覆盖三面：ASGI 过滤器矩阵（/schedule 无豁免、/sessions/ 仅密钥放行）、
PermissionModeService 六态（invalid/not_found/unbound/ok/conflict/failed）、
bypass 值域与 UI 缺省档常量。
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from tests.support import official_probe as probe
from uwork_kernel.assembly.app import build_app
from uwork_kernel.hitl.mode import (
    DEFAULT_SEND_PERMISSION_MODE,
    UI_PERMISSION_MODES,
    PermissionModeService,
    validate_ui_mode,
)
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.space.policy import PermissionModeWhitelistFilter
from uwork_kernel.transport.internal import INTERNAL_MODE_KEY, MODE_INTERNAL_HEADER

# —— ASGI 过滤器矩阵 ——


def _recording_app(seen: list[dict[str, Any]]) -> Starlette:
    async def endpoint(request: Request) -> JSONResponse:
        body = await request.body()
        seen.append({"path": request.url.path, "body": body.decode("utf-8")})
        return JSONResponse({})

    routes = [
        Route("/sessions/s-1", endpoint, methods=["PATCH", "POST", "PUT"]),
        Route("/schedule", endpoint, methods=["POST", "PUT", "PATCH"]),
    ]
    return Starlette(routes=routes)


def _client(app: Starlette) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=PermissionModeWhitelistFilter(app)),
        base_url="http://kernel",
        trust_env=False,
    )


async def test_filter_blocks_bypass_without_internal_key() -> None:
    seen: list[dict[str, Any]] = []
    async with _client(_recording_app(seen)) as client:
        response = await client.patch("/sessions/s-1", json={"permission_mode": "bypass"})
    assert response.status_code == 403
    assert seen == []


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {MODE_INTERNAL_HEADER: "forged"},
        {MODE_INTERNAL_HEADER: ""},
    ],
)
async def test_filter_rejects_wrong_or_missing_key(headers: dict[str, str]) -> None:
    seen: list[dict[str, Any]] = []
    async with _client(_recording_app(seen)) as client:
        response = await client.patch(
            "/sessions/s-1", json={"permission_mode": "bypass"}, headers=headers
        )
    assert response.status_code == 403
    assert seen == []


async def test_filter_allows_bypass_only_with_process_key_on_sessions() -> None:
    seen: list[dict[str, Any]] = []
    async with _client(_recording_app(seen)) as client:
        response = await client.patch(
            "/sessions/s-1",
            json={"permission_mode": "bypass"},
            headers={MODE_INTERNAL_HEADER: INTERNAL_MODE_KEY},
        )
    assert response.status_code == 200
    assert len(seen) == 1
    assert json.loads(seen[0]["body"]) == {"permission_mode": "bypass"}


async def test_filter_schedule_has_no_key_exemption() -> None:
    seen: list[dict[str, Any]] = []
    async with _client(_recording_app(seen)) as client:
        response = await client.post(
            "/schedule",
            json={"permission_mode": "bypass"},
            headers={MODE_INTERNAL_HEADER: INTERNAL_MODE_KEY},
        )
    assert response.status_code == 403
    assert seen == []


async def test_filter_passes_non_bypass_and_malformed_bodies() -> None:
    seen: list[dict[str, Any]] = []
    async with _client(_recording_app(seen)) as client:
        ok_default = await client.patch("/sessions/s-1", json={"permission_mode": "default"})
        ok_edits = await client.patch(
            "/sessions/s-1",
            json={"permission_mode": "accept_edits"},
            headers={MODE_INTERNAL_HEADER: "forged"},
        )
        ok_malformed = await client.patch(
            "/sessions/s-1",
            content=b"{not-json",
            headers={"content-type": "application/json"},
        )
        # bypass 但非 JSON 体：解析失败按透传处理（交由后续校验层），与既有口径一致
        ok_raw = await client.patch(
            "/sessions/s-1",
            content=b"permission_mode=bypass",
            headers={"content-type": "text/plain"},
        )
    assert [r.status_code for r in (ok_default, ok_edits, ok_malformed, ok_raw)] == [
        200, 200, 200, 200,
    ]
    assert len(seen) == 4


# —— 服务六态 ——


class ModeOfficial:
    def __init__(self, *, view: dict[str, Any] | None, fail: Exception | None = None) -> None:
        self.view = view
        self.fail = fail
        self.calls: list[tuple[str, str, str]] = []

    async def locate_session(self, session_id: str) -> dict[str, Any] | None:
        return self.view

    async def update_session_permission(
        self, agent_id: str, session_id: str, mode: str
    ) -> dict[str, Any]:
        self.calls.append((agent_id, session_id, mode))
        if self.fail is not None:
            raise self.fail
        return {"permission_mode": mode}


class ModeSpaces:
    def __init__(self, *, bound: bool) -> None:
        self.bound = bound
        self.seen: list[str] = []

    def workspace_space_status(self, workspace_id: str) -> tuple[str, str] | None:
        self.seen.append(workspace_id)
        return ("space-1", "normal") if self.bound else None


def _view() -> dict[str, Any]:
    return {
        "session": {"id": "s-1", "config": {"workspace_id": "uwdraft-s-1"}},
        "agent_id": "agent-1",
    }


async def test_service_invalid_mode_rejected_without_official_call() -> None:
    official = ModeOfficial(view=_view())
    service = PermissionModeService(official=official, spaces=ModeSpaces(bound=True))
    result = await service.set("s-1", "dont_ask")
    assert result.status == "invalid" and result.status_code == 422
    assert official.calls == []


async def test_service_not_found_when_session_missing() -> None:
    official = ModeOfficial(view=None)
    service = PermissionModeService(official=official, spaces=ModeSpaces(bound=True))
    result = await service.set("s-missing", "bypass")
    assert result.status == "not_found" and result.status_code == 404
    assert official.calls == []


async def test_service_unbound_session_rejected_before_official() -> None:
    official = ModeOfficial(view=_view())
    service = PermissionModeService(official=official, spaces=ModeSpaces(bound=False))
    result = await service.set("s-1", "bypass")
    assert result.status == "unbound" and result.status_code == 409
    assert official.calls == []


async def test_service_ok_carries_agent_and_mode() -> None:
    official = ModeOfficial(view=_view())
    spaces = ModeSpaces(bound=True)
    service = PermissionModeService(official=official, spaces=spaces)
    result = await service.set("s-1", "accept_edits")
    assert result.status == "ok" and result.mode == "accept_edits"
    assert official.calls == [("agent-1", "s-1", "accept_edits")]
    assert spaces.seen == ["uwdraft-s-1"]  # 按官方实例查绑定，不按会话行


async def test_service_official_409_maps_conflict() -> None:
    from uwork_kernel.transport.client import OfficialClientError

    official = ModeOfficial(view=_view(), fail=OfficialClientError("运行中", status_code=409))
    service = PermissionModeService(official=official, spaces=ModeSpaces(bound=True))
    result = await service.set("s-1", "bypass")
    assert result.status == "conflict" and result.status_code == 409
    assert "轮次结束" in result.message


async def test_service_official_other_error_maps_failed() -> None:
    from uwork_kernel.transport.client import OfficialClientError

    official = ModeOfficial(view=_view(), fail=OfficialClientError("500", status_code=500))
    service = PermissionModeService(official=official, spaces=ModeSpaces(bound=True))
    result = await service.set("s-1", "default")
    assert result.status == "failed" and result.status_code == 502


# —— 值域与缺省档 ——


def test_ui_mode_whitelist_and_default() -> None:
    assert UI_PERMISSION_MODES == ("default", "accept_edits", "bypass")
    assert DEFAULT_SEND_PERMISSION_MODE == "accept_edits"
    assert validate_ui_mode("default") and validate_ui_mode("accept_edits")
    assert validate_ui_mode("bypass")
    for forbidden in ("dont_ask", "explore", "yolo", "", "BYPASS"):
        assert not validate_ui_mode(forbidden)


def test_real_create_patch_snapshot_echoes_official_permission_mode(
    tmp_path: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """真实官方创建会话→PATCH→产品快照：只回显 state.permission_context.mode。"""
    secret = b"permission-chain-secret-0123456789"
    account = "qz4m2xk7ab3c"
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    app = build_app(
        data_root, secret=secret, server_url="http://127.0.0.1:1", account_id=account
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    headers = {"x-uwork-kernel-ticket": sign_ticket(secret, account)}
    try:
        with httpx.Client(base_url=base, headers=headers, trust_env=False, timeout=30) as client:
            agent = client.post("/agent/", json={"name": "permission-chain"})
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]
            session = client.post("/sessions/", json={"agent_id": agent_id})
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            patched = client.patch(
                f"/sessions/{session_id}",
                params={"agent_id": agent_id},
                json={"permission_mode": "default"},
            )
            assert patched.status_code == 200, patched.text
            snapshot = client.get(f"/v1/chat/{session_id}/snapshot")
            assert snapshot.status_code == 200, snapshot.text
            assert snapshot.json()["permission_mode"] == "default"
    finally:
        probe._stop_server(server)
