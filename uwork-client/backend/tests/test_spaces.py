"""工作空间执行根与会话关联判据（T-a01；US-CLI-11 半边；§8.3/§8.6/§8.13）。

官方运行时驱动先例（tests/test_e2e_foundation.py）：真起账号运行时
（build_app＝官方 create_app＋产品路由），官方 ``POST /sessions/`` 创建会话
（不传 cwd、不把 space_id 传为官方 workspace_id，§8.6 消费形态），产品面经
真实 HTTP 消费：

- a01-1 未指定空间创建会话 → 按会话默认空间落位/命名（§8.6 D-09）；
- a01-2 官方会话创建成功但本地关联写入失败（独占锁注入中断）→ 显式报错、
  可幂等补齐；补齐前无归属会话执行被拒（首红判据 SPACE_SESSION_UNBOUND）；
- a01-3 执行根失效（路径删除）→ SPACE_EXECUTION_ROOT_UNAVAILABLE 提示
  重新绑定，不静默切账号层目录；
- a01-4 S1 根 A 创建→切主 B→S2 用 B；重启＋新管理器实例后快照不变
  （§8.3 固定用例：不重新读取当前主文件夹）。
"""

from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
import test_official_execution_probe as probe

from uwork_kernel.app import build_app
from uwork_kernel.identity import sign_ticket
from uwork_kernel.spaces import (
    SPACE_EXECUTION_ROOT_UNAVAILABLE,
    SPACE_SESSION_UNBOUND,
    SpaceError,
    SpaceWorkspaceManager,
)

SECRET = b"t-a01-spaces-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"
DEVICE_ID = "spacesdev0001"


def _setup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """真起账号运行时（数据根隔离在 tmp）；设备身份经真实通道登记（§7.14）。"""
    data_root = tmp_path / "data-root"
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    app = build_app(
        data_root, secret=SECRET, server_url="http://127.0.0.1:1", account_id=ACCOUNT
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
        dev = c.post(
            "/v1/device/identity",
            json={
                "account_id": ACCOUNT,
                "device_id": DEVICE_ID,
                "public_key_fingerprint": "ab" * 32,
            },
        )
        assert dev.status_code == 200, dev.text
    return SimpleNamespace(
        data_root=data_root,
        account_dir=account_dir,
        platform_db=account_dir / "platform.db",
        base=base,
        ticket=ticket,
        server=server,
        manager=SpaceWorkspaceManager(account_dir),
    )


def _client(stack: SimpleNamespace, timeout: float = 30) -> httpx.Client:
    return httpx.Client(
        base_url=stack.base, headers=stack.ticket, trust_env=False, timeout=timeout
    )


def _official_session(client: httpx.Client, name: str) -> tuple[str, str]:
    """官方会话创建（§8.6 消费形态：不带 cwd、不带 workspace_id）。

    返回 (agent_id, session_id)：列表端点按 agent_id 过滤（foundation 先例）。
    """
    agent = client.post("/agent/", json={"name": f"agent-{name}"})
    assert agent.status_code == 201, agent.text
    agent_id = agent.json()["agent_id"]
    created = client.post(
        "/sessions/",
        json={"agent_id": agent_id, "name": name},
    )
    assert created.status_code == 201, created.text
    return agent_id, created.json()["session_id"]


def _seed_primary_folder(
    stack: SimpleNamespace, space_id: str, real_path: Path, *, primary: bool = True
) -> None:
    """种文件夹行（绑定/设主 API 属 T-a03；本任务只验执行根快照语义）。"""
    with sqlite3.connect(stack.platform_db) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            "INSERT INTO business_space_folder"
            " (id, space_id, path, real_path, alias, mode, is_primary, device_id,"
            "  added_at) VALUES (?, ?, ?, ?, NULL, 'readwrite', ?, ?, ?)",
            (
                "fld" + f"{len(real_path.parts) % 10}{space_id[-8:]}{real_path.name[-2:]}",
                space_id,
                str(real_path),
                str(real_path.resolve()),
                int(primary),
                DEVICE_ID,
                "2026-11-23T00:00:00+00:00",
            ),
        )
        conn.commit()


def _session_config(client: httpx.Client, agent_id: str, session_id: str) -> dict:
    """官方读法＝列表端点（/sessions/{id} 仅 DELETE；405 先例见 foundation）。"""
    listed = client.get("/sessions/", params={"agent_id": agent_id})
    assert listed.status_code == 200, listed.text
    return next(
        item["session"]["config"]
        for item in listed.json()["sessions"]
        if item["session"]["id"] == session_id
    )


def test_a01_1_unspecified_space_falls_to_per_session_default(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a01-1：未指定空间 → 各自落 kind=default 默认空间、账号层目录、序号命名。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            agent1_id, s1 = _official_session(c, "会话一")
            first = c.post(f"/v1/sessions/{s1}/bind", json={})
            assert first.status_code == 200, first.text
            body = first.json()
            assert body["kind"] == "default"
            assert body["space_name"] == "默认空间 · 1"
            root1 = Path(body["execution_root"])
            assert root1 == stack.account_dir / "spaces" / body["space_id"]
            assert root1.is_dir()
            assert body["device_id"] == DEVICE_ID

            _agent2_id, s2 = _official_session(c, "会话二")
            second = c.post(f"/v1/sessions/{s2}/bind", json={})
            assert second.status_code == 200, second.text
            second_body = second.json()
            assert second_body["space_name"] == "默认空间 · 2"
            assert second_body["space_id"] != body["space_id"]

            # §8.6 消费形态核验：官方会话 cwd 保持空（查看锚点不使用，§8.1）
            config = _session_config(c, agent1_id, s1)
            assert config.get("cwd") is None, config

        with sqlite3.connect(stack.platform_db) as conn:
            rows = conn.execute(
                "SELECT id, owner_type, owner_id, kind, default_session_id, status"
                " FROM business_space ORDER BY created_at"
            ).fetchall()
        assert rows == [
            (body["space_id"], "account", ACCOUNT, "default", s1, "active"),
            (second_body["space_id"], "account", ACCOUNT, "default", s2, "active"),
        ]
        # 执行根解析＝持久化快照（§8.3）
        assert stack.manager.resolve_execution_root(s1) == root1
        assert stack.manager.resolve_execution_root(s2) == Path(
            second_body["execution_root"]
        )
    finally:
        probe._stop_server(stack.server)


def test_a01_2_write_failure_explicit_then_idempotent_repair(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a01-2：本地关联写入失败注入中断 → 显式报错可幂等补齐；无归属会话不运行。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack, timeout=60) as c:
            _agent_id, session_id = _official_session(c, "中断会话")
            # 注入中断：另一连接独占 platform.db 写锁，本地关联写入必失败
            lock = sqlite3.connect(stack.platform_db, timeout=1.0)
            lock.isolation_level = None
            lock.execute("BEGIN EXCLUSIVE")
            try:
                failed = c.post(f"/v1/sessions/{session_id}/bind", json={})
                assert failed.status_code == 503, failed.text  # 显式报错，不静默吞
                assert "关联" in failed.json()["detail"]["message"]
            finally:
                lock.execute("ROLLBACK")
                lock.close()

            # 首红判据（§8.3）：补齐前无归属会话执行被拒
            with pytest.raises(SpaceError) as unbound:
                stack.manager.resolve_execution_root(session_id)
            assert unbound.value.code == SPACE_SESSION_UNBOUND

            # 幂等补齐：同参重试成功，执行根就绪
            repaired = c.post(f"/v1/sessions/{session_id}/bind", json={})
            assert repaired.status_code == 200, repaired.text
            root = Path(repaired.json()["execution_root"])
            assert stack.manager.resolve_execution_root(session_id) == root

        with sqlite3.connect(stack.platform_db) as conn:
            (default_count,) = conn.execute(
                "SELECT COUNT(*) FROM business_space WHERE kind='default'"
            ).fetchone()
            (binding_count,) = conn.execute(
                "SELECT COUNT(*) FROM business_space_session"
            ).fetchone()
        assert (default_count, binding_count) == (1, 1)  # 失败尝试零残留（同事务回滚）
    finally:
        probe._stop_server(stack.server)


def test_a01_3_execution_root_unavailable_requests_rebind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a01-3：执行根失效（路径删除）→ 提示重新绑定，不静默切账号层目录。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            _agent_id, session_id = _official_session(c, "根失效会话")
        folder_a = tmp_path / "folders" / "a"
        folder_a.mkdir(parents=True)
        space = stack.manager.create_space("项目空间")
        _seed_primary_folder(stack, space.id, folder_a)
        with _client(stack) as c:
            bound = c.post(
                f"/v1/sessions/{session_id}/bind", json={"space_id": space.id}
            )
            assert bound.status_code == 200, bound.text
            assert Path(bound.json()["execution_root"]) == folder_a.resolve()

        shutil.rmtree(folder_a)  # 执行根失效（路径删除）
        with pytest.raises(SpaceError) as unavailable:
            stack.manager.resolve_execution_root(session_id)
        assert unavailable.value.code == SPACE_EXECUTION_ROOT_UNAVAILABLE
        assert "重新绑定" in unavailable.value.message
        # 不静默切账号层目录：不回落数据根账号层 spaces/<id>（该路径未被创建）
        assert not (stack.account_dir / "spaces" / space.id).exists()
    finally:
        probe._stop_server(stack.server)


def test_a01_4_primary_switch_snapshot_persists_across_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a01-4（§8.3 固定用例）：S1 根 A→切主 B→S2 用 B；重启＋清缓存后仍成立。"""
    stack = _setup(tmp_path, monkeypatch)
    folder_a = tmp_path / "folders" / "a"
    folder_b = tmp_path / "folders" / "b"
    folder_a.mkdir(parents=True)
    folder_b.mkdir(parents=True)
    space = stack.manager.create_space("固定用例空间")
    _seed_primary_folder(stack, space.id, folder_a)
    try:
        with _client(stack) as c:
            _agent1_id, s1 = _official_session(c, "S1")
            bind1 = c.post(f"/v1/sessions/{s1}/bind", json={"space_id": space.id})
            assert bind1.status_code == 200, bind1.text
            assert Path(bind1.json()["execution_root"]) == folder_a.resolve()

            # 切主 A→B（设主 API 属 T-a03；此处按语义翻主后再验快照）
            with sqlite3.connect(stack.platform_db) as conn:
                conn.execute("PRAGMA foreign_keys=ON")
                conn.execute(
                    "UPDATE business_space_folder SET is_primary=0"
                    " WHERE space_id=? AND device_id=?",
                    (space.id, DEVICE_ID),
                )
                conn.commit()
            _seed_primary_folder(stack, space.id, folder_b)

            _agent2_id, s2 = _official_session(c, "S2")
            bind2 = c.post(f"/v1/sessions/{s2}/bind", json={"space_id": space.id})
            assert bind2.status_code == 200, bind2.text
            assert Path(bind2.json()["execution_root"]) == folder_b.resolve()

        # 切主只影响之后新建的会话：S1 恒用 A（不重读当前主文件夹）
        assert stack.manager.resolve_execution_root(s1) == folder_a.resolve()
        assert stack.manager.resolve_execution_root(s2) == folder_b.resolve()
    finally:
        probe._stop_server(stack.server)

    # 重启（同数据根重建运行时）＋新管理器实例（进程内缓存清空语义）
    app = build_app(
        stack.data_root,
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        account_id=ACCOUNT,
    )
    server = probe._start_server(app)
    try:
        base = f"http://127.0.0.1:{probe._get_port(server)}"
        with httpx.Client(
            base_url=base, headers=stack.ticket, trust_env=False, timeout=30
        ) as c:
            again = c.post(f"/v1/sessions/{s1}/bind", json={"space_id": space.id})
            assert again.status_code == 200, again.text
            # 同空间幂等补齐不动旧快照：仍 A 而非当前主 B
            assert Path(again.json()["execution_root"]) == folder_a.resolve()
    finally:
        probe._stop_server(server)
    fresh = SpaceWorkspaceManager(stack.account_dir)
    assert fresh.resolve_execution_root(s1) == folder_a.resolve()
    assert fresh.resolve_execution_root(s2) == folder_b.resolve()
