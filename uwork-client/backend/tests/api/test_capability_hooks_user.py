"""用户级 hooks 写面与统一读面端点判据（§3.18/§3.20.8）。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from uwork_kernel.api.capability_hooks import build_hooks_router
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.hooks_manifest import HOOKS_SCHEMA_1_1_0
from uwork_kernel.capability.plugin_manifest import PLUGIN_SCHEMA_1_1_0
from uwork_kernel.capability.user_hooks import USER_HOOKS_CONFIG_INVALID
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.db import init_databases

ACCOUNT = "qz4m2xk7ab3c"
PLUGIN_A = "aaaaaaaaaaaa"


@pytest.fixture(autouse=True)
def _data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _assembly(tmp_path: Path) -> AssemblyInput:
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    return AssemblyInput(tmp_path / "data", account_dir)


def _plugin(assembly: AssemblyInput) -> None:
    directory = assembly.account_dir / "capabilities" / "plugins" / PLUGIN_A
    (directory / "hooks").mkdir(parents=True)
    (directory / "plugin.json").write_text(json.dumps({
        "$schema": PLUGIN_SCHEMA_1_1_0, "name": "demo", "version": "1.0.0",
    }), encoding="utf-8")
    (directory / "hooks.json").write_text(json.dumps({
        "$schema": HOOKS_SCHEMA_1_1_0,
        "hooks": {"PreToolUse": [{"command": "./hooks/check", "args": ["--a"]}]},
    }), encoding="utf-8")


def _client(assembly: AssemblyInput, account_id: str | None = ACCOUNT) -> httpx.AsyncClient:
    app = FastAPI()
    app.include_router(build_hooks_router(
        assembly, account_id=account_id, mutation_lock=asyncio.Lock()))
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel")


def _payload() -> dict[str, object]:
    return {"hooks": {"PostToolUse": [{"matcher": "Write", "hooks": [
        {"type": "command", "command": "echo hi"},
    ]}]}}


async def test_put_valid_persists_and_recomputes(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    async with _client(assembly) as client:
        resp = await client.put("/v1/capabilities/hooks/user",
                                json={**_payload(), "state": {"PostToolUse:0:0": False}})
        assert resp.status_code == 200, resp.text
        view = resp.json()
        assert view["state"] == {"PostToolUse:0:0": False}
        assert runtime_paths.account_user_hooks_file(ACCOUNT).is_file()
        got = await client.get("/v1/capabilities/hooks/user")
        assert got.json() == view


async def test_put_invalid_fixed_code_and_field(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    async with _client(assembly) as client:
        resp = await client.put("/v1/capabilities/hooks/user", json={"hooks": {
            "PreToolUse": [{"hooks": [{"type": "command", "command": ""}]}]}})
        assert resp.status_code == 422, resp.text
        detail = resp.json()["detail"]
        assert detail["code"] == USER_HOOKS_CONFIG_INVALID
        assert "field" in detail
        assert not runtime_paths.account_user_hooks_file(ACCOUNT).exists()


async def test_put_non_dict_payload_rejected(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    async with _client(assembly) as client:
        resp = await client.put("/v1/capabilities/hooks/user", json=[1, 2])
        assert resp.status_code == 422
        assert resp.json()["detail"]["code"] == USER_HOOKS_CONFIG_INVALID


async def test_get_user_empty(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    async with _client(assembly) as client:
        resp = await client.get("/v1/capabilities/hooks/user")
        assert resp.status_code == 200
        assert resp.json() == {"hooks": {}, "state": {}}


async def test_get_hooks_includes_user_row(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    async with _client(assembly) as client:
        await client.put("/v1/capabilities/hooks/user", json=_payload())
        resp = await client.get("/v1/capabilities/hooks")
        rows = resp.json()["hooks"]
        assert rows[0]["source"] == "user"
        assert rows[0]["events"][0]["handlers"][0]["command"] == "echo hi"


async def test_get_plugin_body(tmp_path: Path) -> None:
    assembly = _assembly(tmp_path)
    _plugin(assembly)
    async with _client(assembly) as client:
        resp = await client.get(f"/v1/capabilities/{PLUGIN_A}/hooks")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["plugin_id"] == PLUGIN_A
        assert body["events"][0]["handlers"][0]["args"] == ["--a"]