"""工作空间执行根与会话关联判据（T-a01；US-CLI-11 半边；§8.3/§8.6/§8.13）。

官方运行时驱动先例（tests/e2e/test_e2e_foundation.py）：真起账号运行时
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

import inspect
import json
import re
import shutil
import sqlite3
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from tests.support import official_probe as probe
from uwork_kernel.api.spaces import build_spaces_router
from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.db import init_databases
from uwork_kernel.platform.device import register_locally
from uwork_kernel.platform.errors import SPACE_SESSION_UNBOUND
from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.space.crud import STATUS_BY_CODE, SpaceCrudManager
from uwork_kernel.space.manager import (
    SPACE_EXECUTION_ROOT_UNAVAILABLE,
    SPACE_FOLDER_DUPLICATE,
    SPACE_FOLDER_IN_USE,
    SPACE_FOLDER_OUT_OF_SCOPE,
    SPACE_LIMIT_REACHED,
    SPACE_NAME_TAKEN,
    SPACE_PRIMARY_REQUIRED,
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
    # 设备设置（US-CLI-201；§11.18.5）：默认任务目录隔离在 tmp，
    # 既不落真实文档目录，也能验证「新任务用默认根、旧任务读快照」。
    default_base = tmp_path / "default-base"
    default_base.mkdir(parents=True, exist_ok=True)
    data_root.mkdir(parents=True, exist_ok=True)
    (data_root / "settings.device.json").write_text(
        json.dumps({
            "schema_version": 2,
            "appearance": {"selection": "system", "font_size": "standard"},
            "storage": {"default_base_path": str(default_base)},
        }),
        encoding="utf-8",
    )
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
        default_base=default_base,
        manager=SpaceWorkspaceManager(account_dir),
    )


def _client(stack: SimpleNamespace, timeout: float = 30) -> httpx.Client:
    return httpx.Client(
        base_url=stack.base, headers=stack.ticket, trust_env=False, timeout=timeout
    )


def _product_workspace_id(name: str) -> str:
    """产品工作区实例身份（§8.3）：测试内按会话名派生，保持可读且唯一。"""
    return f"uwdraft_{name}"


def _official_session(client: httpx.Client, name: str) -> tuple[str, str]:
    """官方会话创建（§8.6 消费形态：不带 cwd），带产品工作区实例身份。

    返回 (agent_id, session_id)；实例身份由 _product_workspace_id(name) 复原。
    """
    agent = client.post("/agent/", json={"name": f"agent-{name}"})
    assert agent.status_code == 201, agent.text
    agent_id = agent.json()["agent_id"]
    created = client.post(
        "/sessions/",
        json={
            "agent_id": agent_id,
            "name": name,
            "workspace_id": _product_workspace_id(name),
        },
    )
    assert created.status_code == 201, created.text
    return agent_id, created.json()["session_id"]


def _bind_session(
    stack: SimpleNamespace, name: str, session_id: str, space_id: str | None = None
) -> dict[str, Any]:
    """内核绑定路径（prepare_session_binding＋bind_prepared；先建后绑端点已删除）。"""
    workspace_id = _product_workspace_id(name)
    prepared = stack.manager.prepare_session_binding(
        space_id, owner_key=workspace_id, workspace_id=workspace_id
    )
    binding = stack.manager.bind_prepared(session_id, prepared)
    space = stack.manager.get_space(binding.space_id)
    return {
        "session_id": binding.session_id,
        "space_id": binding.space_id,
        "space_name": space.name,
        "kind": space.kind,
        "execution_root": binding.execution_root,
        "device_id": binding.device_id,
    }


def _seed_primary_folder(
    stack: SimpleNamespace, space_id: str, real_path: Path, *, primary: bool = True
) -> str:
    """经真实 API 绑定文件夹（T-a03 后弃 SQL 种行；返回 folder_id）。"""
    folder = stack.manager.bind_folder(space_id, str(real_path))
    if primary and not folder.is_primary:
        stack.manager.set_primary(space_id, folder.id)
    return folder.id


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
    """a01-1：未指定空间 → 各自落 kind=default 默认空间、账号层目录、YYYYMMDDHHMM-X 命名。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            agent1_id, s1 = _official_session(c, "会话一")
            body = _bind_session(stack, "会话一", s1)
            assert body["kind"] == "default"
            assert re.fullmatch(r"\d{12}-0", body["space_name"]), body["space_name"]
            root1 = Path(body["execution_root"])
            # 新任务默认根＝设备默认目录 base/account_id/space_id（US-CLI-201；§11.18.5）；
            # 既有任务的 execution_root 快照不变（旧根快照恢复逻辑不改）。
            assert root1 == stack.default_base / ACCOUNT / body["space_id"]
            assert root1.is_dir()
            assert body["device_id"] == DEVICE_ID

            _agent2_id, s2 = _official_session(c, "会话二")
            second_body = _bind_session(stack, "会话二", s2)
            assert re.fullmatch(r"\d{12}-1", second_body["space_name"]), second_body["space_name"]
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
        # 执行根解析＝持久化快照（§8.3），按官方工作区实例取
        assert stack.manager.resolve_execution_root(
            _product_workspace_id("会话一")
        ) == root1
        assert stack.manager.resolve_execution_root(
            _product_workspace_id("会话二")
        ) == Path(second_body["execution_root"])
    finally:
        probe._stop_server(stack.server)


def test_sidebar_bindings_listing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """US-CLI-16 侧栏半边：GET /v1/sessions/bindings 返回会话→空间归属全量清单。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            _agent1_id, s1 = _official_session(c, "会话一")
            _agent2_id, s2 = _official_session(c, "会话二")
            space = stack.manager.create_space("公文整理")
            _bind_session(stack, "会话一", s1)
            _bind_session(stack, "会话二", s2, space.id)

            listed = c.get("/v1/sessions/bindings")
            assert listed.status_code == 200, listed.text
            rows = listed.json()["bindings"]
            space_of = {row["session_id"]: row["space_id"] for row in rows}
            assert space_of[s2] == space.id
            assert stack.manager.get_space(space_of[s1]).kind == "default"
            assert len(rows) == 2
    finally:
        probe._stop_server(stack.server)


def test_spaces_projection_session_count(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """P2-1（T18 复审）：GET /v1/spaces 投影附 session_count（§14.6 删除确认口径）。

    口径＝空间删除 _session_ids 同一集合：business_space_session 全部绑定行，
    含 archived_at 非空的已归档会话（归档入口弹窗文案据此显示任务数，不低估）；
    PATCH/POST 单对象响应同步注入；空空间计 0。
    """
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            empty = stack.manager.create_space("空空间")
            multi = stack.manager.create_space("多会话空间")
            _agent1_id, s1 = _official_session(c, "会话一")
            _agent2_id, s2 = _official_session(c, "会话二")
            _agent3_id, s3 = _official_session(c, "会话三")
            for name, sid in (("会话一", s1), ("会话二", s2), ("会话三", s3)):
                _bind_session(stack, name, sid, multi.id)
            archived = c.post(f"/v1/sessions/{s3}/archive")
            assert archived.status_code == 204, archived.text

            listed = c.get("/v1/spaces")
            assert listed.status_code == 200, listed.text
            rows = {row["id"]: row for row in listed.json()["spaces"]}
            assert rows[empty.id]["session_count"] == 0
            # 3＝两活跃＋一已归档（删除口径含归档，不低估）
            assert rows[multi.id]["session_count"] == 3

            patched = c.patch(
                f"/v1/spaces/{multi.id}", json={"name": "多会话空间·改名"}
            )
            assert patched.status_code == 200, patched.text
            assert patched.json()["session_count"] == 3

            created = c.post("/v1/spaces", json={"name": "新建空间"})
            assert created.status_code == 200, created.text
            assert created.json()["session_count"] == 0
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
                with pytest.raises(sqlite3.OperationalError):  # 显式报错，不静默吞
                    _bind_session(stack, "中断会话", session_id)
            finally:
                lock.execute("ROLLBACK")
                lock.close()

            # 首红判据（§8.3）：补齐前无归属实例执行被拒
            with pytest.raises(SpaceError) as unbound:
                stack.manager.resolve_execution_root(_product_workspace_id("中断会话"))
            assert unbound.value.code == SPACE_SESSION_UNBOUND

            # 幂等补齐：同参重试成功，执行根就绪
            repaired = _bind_session(stack, "中断会话", session_id)
            root = Path(repaired["execution_root"])
            assert stack.manager.resolve_execution_root(
                _product_workspace_id("中断会话")
            ) == root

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
        bound = _bind_session(stack, "根失效会话", session_id, space.id)
        assert Path(bound["execution_root"]) == folder_a.resolve()

        shutil.rmtree(folder_a)  # 执行根失效（路径删除）
        with pytest.raises(SpaceError) as unavailable:
            stack.manager.resolve_execution_root(_product_workspace_id("根失效会话"))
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
            bind1 = _bind_session(stack, "S1", s1, space.id)
            assert Path(bind1["execution_root"]) == folder_a.resolve()

            # 切主 A→B（真实 set_primary API；T-a03 落地后弃 SQL 种行）
            folder_b_id = _seed_primary_folder(stack, space.id, folder_b, primary=False)
            stack.manager.set_primary(space.id, folder_b_id)

            _agent2_id, s2 = _official_session(c, "S2")
            bind2 = _bind_session(stack, "S2", s2, space.id)
            assert Path(bind2["execution_root"]) == folder_b.resolve()

        # 切主只影响之后新建的实例：S1 恒用 A（不重读当前主文件夹）
        assert stack.manager.resolve_execution_root(
            _product_workspace_id("S1")
        ) == folder_a.resolve()
        assert stack.manager.resolve_execution_root(
            _product_workspace_id("S2")
        ) == folder_b.resolve()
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
    probe._stop_server(server)
    fresh = SpaceWorkspaceManager(stack.account_dir)
    assert fresh.resolve_execution_root(
        _product_workspace_id("S1")
    ) == folder_a.resolve()
    assert fresh.resolve_execution_root(
        _product_workspace_id("S2")
    ) == folder_b.resolve()


# —— T-a02 空间 CRUD 与左侧两组数据面（US-CLI-11/16；§8.2/§8.6/§8.13）——


def test_a02_1_space_crud_endpoint_chain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a02-1 正例链：POST /v1/spaces 创建普通空间 → GET 列表 → PATCH 改名/转普通/归档。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            created = c.post("/v1/spaces", json={"name": "  政务文档  "})
            assert created.status_code == 200, created.text
            space = created.json()
            assert space["kind"] == "normal"
            assert space["status"] == "active"
            assert space["name"] == "政务文档"  # 首尾空白归一

            _agent_id, s1 = _official_session(c, "会话一")
            default_id = _bind_session(stack, "会话一", s1)["space_id"]

            listed = c.get("/v1/spaces")
            assert listed.status_code == 200, listed.text
            rows = {row["name"]: row for row in listed.json()["spaces"]}
            default_names = {name for name in rows if re.fullmatch(r"\d{12}-\d+", name)}
            assert set(rows) - default_names == {"政务文档"}  # 两组数据面：kind 供前端分组
            assert len(default_names) == 1

            renamed = c.patch(f"/v1/spaces/{space['id']}", json={"name": "政务文档二"})
            assert renamed.status_code == 200, renamed.text
            assert renamed.json()["name"] == "政务文档二"

            # 默认空间可转普通（§8.6 转换行；归属会话标记清空）
            converted = c.patch(f"/v1/spaces/{default_id}", json={"convert_default": True})
            assert converted.status_code == 200, converted.text
            assert converted.json()["kind"] == "normal"
            assert converted.json()["default_session_id"] is None

            # 默认空间不可删、只可归档（§8.6 删除行）；归档后列表默认过滤
            archived = c.patch(f"/v1/spaces/{default_id}", json={"archived": True})
            assert archived.status_code == 200, archived.text
            assert archived.json()["status"] == "archived"
            listed_again = c.get("/v1/spaces")
            ids = {row["id"] for row in listed_again.json()["spaces"]}
            assert default_id not in ids and space["id"] in ids
        with sqlite3.connect(stack.platform_db) as conn:
            kinds = conn.execute(
                "SELECT kind, default_session_id, status FROM business_space WHERE id=?",
                (default_id,),
            ).fetchone()
        assert kinds == ("normal", None, "archived")
    finally:
        probe._stop_server(stack.server)


def test_a02_2_duplicate_active_name_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a02-2 负例：同账号活跃空间重名（创建/改名）拒绝 SPACE_NAME_TAKEN。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            first = c.post("/v1/spaces", json={"name": "同名空间"})
            assert first.status_code == 200, first.text
            dup_create = c.post("/v1/spaces", json={"name": "同名空间"})
            assert dup_create.status_code == 409, dup_create.text
            assert dup_create.json()["detail"]["code"] == SPACE_NAME_TAKEN

            other = c.post("/v1/spaces", json={"name": "另一空间"})
            assert other.status_code == 200, other.text
            dup_rename = c.patch(
                f"/v1/spaces/{other.json()['id']}", json={"name": "同名空间"}
            )
            assert dup_rename.status_code == 409, dup_rename.text
            assert dup_rename.json()["detail"]["code"] == SPACE_NAME_TAKEN
    finally:
        probe._stop_server(stack.server)


def test_a02_3_active_space_limit_20(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a02-3 负例：同账号活跃自定义空间达上限 20 再建拒绝；默认空间与归档不占额。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            for index in range(20):
                created = c.post("/v1/spaces", json={"name": f"空间{index:02d}"})
                assert created.status_code == 200, created.text
            over = c.post("/v1/spaces", json={"name": "第21个"})
            assert over.status_code == 409, over.text
            assert over.json()["detail"]["code"] == SPACE_LIMIT_REACHED

        # 归档释放活跃名额（活跃口径）
        with _client(stack) as c:
            first_id = c.get("/v1/spaces").json()["spaces"][0]["id"]
            archived = c.patch(f"/v1/spaces/{first_id}", json={"archived": True})
            assert archived.status_code == 200, archived.text
            recreated = c.post("/v1/spaces", json={"name": "第21个"})
            assert recreated.status_code == 200, recreated.text
            # 上限不拦按会话默认空间（自动落位，非用户显式创建）
            _agent_id, s1 = _official_session(c, "限额期会话")
            assert _bind_session(stack, "限额期会话", s1)["kind"] == "default"
    finally:
        probe._stop_server(stack.server)


def test_a02_4_recycle_bin_retired_default_space_archive_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a02-4（§8.15 退役回写）：30 天回收站作废——软删方法/常量删除、不写墓碑列；
    默认空间只可归档；空间/任务永久删除统一走 §8.15 删除端点（test_spaces_delete）。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        # 旧软删路径整体退役：manager 方法与 30 天常量不再存在
        assert not hasattr(stack.manager, "delete_space")
        from uwork_kernel.space.crud import SpaceCrudManager

        assert not any(
            "PURGE" in name for name in vars(SpaceCrudManager)
        )

        with _client(stack) as c:
            _agent_id, s1 = _official_session(c, "会话")
            default_id = _bind_session(stack, "会话", s1)["space_id"]

            # 默认空间只可归档（§8.6 保留语义）；归档后列表默认过滤
            archived = c.patch(f"/v1/spaces/{default_id}", json={"archived": True})
            assert archived.status_code == 200, archived.text
            assert archived.json()["status"] == "archived"
            listed_ids = {row["id"] for row in c.get("/v1/spaces").json()["spaces"]}
            assert default_id not in listed_ids

        # 归档路径不写软删墓碑列（迁移已清空，新代码不再写入）
        with sqlite3.connect(stack.platform_db) as conn:
            row = conn.execute(
                "SELECT deleted_at, purge_after, status FROM business_space WHERE id=?",
                (default_id,),
            ).fetchone()
        assert row == (None, None, "archived")
        # 同名可重建（部分索引只统计未删除行；归档行不占活跃名）
        rebuilt = stack.manager.create_space("新建空间")
        assert rebuilt.id != default_id
    finally:
        probe._stop_server(stack.server)


def test_ws_meta_create_with_first_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """元数据校验与首文件夹同事务：失败不落空间，成功首文件夹为主。"""
    stack = _setup(tmp_path, monkeypatch)
    folder = tmp_path / "folders" / "meta"
    folder.mkdir(parents=True)
    try:
        with _client(stack) as c:
            invalid_icon = c.post(
                "/v1/spaces",
                json={
                    "name": "元数据空间",
                    "icon": "invalid",
                    "folder": {"real_path": str(folder), "confirmed": False},
                },
            )
            assert invalid_icon.status_code == 422, invalid_icon.text
            assert c.get("/v1/spaces").json()["spaces"] == []

            missing_folder = c.post(
                "/v1/spaces",
                json={
                    "name": "元数据空间",
                    "folder": {"real_path": str(tmp_path / "missing"), "confirmed": False},
                },
            )
            assert missing_folder.status_code == 422, missing_folder.text
            assert c.get("/v1/spaces").json()["spaces"] == []

            created = c.post(
                "/v1/spaces",
                json={
                    "name": "元数据空间",
                    "icon": "doc",
                    "color": "seal",
                    "folder": {"real_path": str(folder), "confirmed": False},
                },
            )
            assert created.status_code == 200, created.text
            space = created.json()
            assert space["icon"] == "doc"
            assert space["color"] == "seal"
            folders = c.get(f"/v1/spaces/{space['id']}/folders").json()["folders"]
            assert len(folders) == 1
            assert folders[0]["is_primary"] is True
            assert folders[0]["real_path"] == str(folder.resolve())

            patched = c.patch(
                f"/v1/spaces/{space['id']}", json={"icon": "table", "color": "blue"}
            )
            assert patched.status_code == 200, patched.text
            assert patched.json()["name"] == "元数据空间"
            assert patched.json()["icon"] == "table"
            assert patched.json()["color"] == "blue"

            invalid_color = c.patch(
                f"/v1/spaces/{space['id']}", json={"color": "invalid"}
            )
            assert invalid_color.status_code == 422, invalid_color.text
    finally:
        probe._stop_server(stack.server)


def test_ws_removable_folder_requires_confirmed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """可移动盘未确认返回新错误码且不落空间，确认后同事务创建并设主。"""
    stack = _setup(tmp_path, monkeypatch)
    folder = tmp_path / "folders" / "removable"
    folder.mkdir(parents=True)
    monkeypatch.setattr("uwork_kernel.space.folders._looks_removable", lambda _path: True)
    try:
        with _client(stack) as c:
            rejected = c.post(
                "/v1/spaces",
                json={
                    "name": "可移动盘空间",
                    "folder": {"real_path": str(folder), "confirmed": False},
                },
            )
            assert rejected.status_code == 422, rejected.text
            assert rejected.json()["detail"]["code"] == "SPACE_FOLDER_CONFIRM_REQUIRED"
            assert c.get("/v1/spaces").json()["spaces"] == []

            created = c.post(
                "/v1/spaces",
                json={
                    "name": "可移动盘空间",
                    "folder": {"real_path": str(folder), "confirmed": True},
                },
            )
            assert created.status_code == 200, created.text
            space_id = created.json()["id"]
            folders = c.get(f"/v1/spaces/{space_id}/folders").json()["folders"]
            assert len(folders) == 1
            assert folders[0]["is_primary"] is True
    finally:
        probe._stop_server(stack.server)


# —— T-a03 绑定/解绑/主文件夹（US-CLI-12/13/15；§8.2/§8.5-L1/§8.13；a03-5=BV-1 补验）——


def test_a03_1_data_root_and_memory_root_binding_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a03-1：数据根内任何目录与记忆根绑定拒绝（L1 红线，SPACE_FOLDER_OUT_OF_SCOPE）。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        with _client(stack) as c:
            space = c.post("/v1/spaces", json={"name": "红线空间"})
            assert space.status_code == 200, space.text
            space_id = space.json()["id"]

            inside_data_root = stack.account_dir / "spaces"
            inside_data_root.mkdir(parents=True, exist_ok=True)
            rejected_root = c.post(
                f"/v1/spaces/{space_id}/folders",
                json={"real_path": str(inside_data_root)},
            )
            assert rejected_root.status_code == 422, rejected_root.text
            assert rejected_root.json()["detail"]["code"] == SPACE_FOLDER_OUT_OF_SCOPE

            memory_root = stack.account_dir / "memory"
            memory_root.mkdir(parents=True, exist_ok=True)
            rejected_memory = c.post(
                f"/v1/spaces/{space_id}/folders",
                json={"real_path": str(memory_root)},
            )
            assert rejected_memory.status_code == 422, rejected_memory.text
            assert rejected_memory.json()["detail"]["code"] == SPACE_FOLDER_OUT_OF_SCOPE

            # 数据根本身同拒；数据根外正常目录可绑（对照组）
            rejected_root_itself = c.post(
                f"/v1/spaces/{space_id}/folders",
                json={"real_path": str(stack.data_root)},
            )
            assert rejected_root_itself.status_code == 422, rejected_root_itself.text
            outside = tmp_path / "folders" / "normal"
            outside.mkdir(parents=True)
            ok_bind = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(outside)}
            )
            assert ok_bind.status_code == 200, ok_bind.text
    finally:
        probe._stop_server(stack.server)


def test_a03_2_duplicate_real_path_binding_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a03-2：同真实路径重复绑定（含符号链接归一）判重拒绝 SPACE_FOLDER_DUPLICATE。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        folder = tmp_path / "folders" / "actual"
        folder.mkdir(parents=True)
        link = tmp_path / "folders" / "link-to-actual"
        link.symlink_to(folder)
        with _client(stack) as c:
            space = c.post("/v1/spaces", json={"name": "判重空间"})
            space_id = space.json()["id"]
            first = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder)}
            )
            assert first.status_code == 200, first.text
            assert first.json()["real_path"] == str(folder.resolve())

            dup = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder)}
            )
            assert dup.status_code == 409, dup.text
            assert dup.json()["detail"]["code"] == SPACE_FOLDER_DUPLICATE

            via_symlink = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(link)}
            )
            assert via_symlink.status_code == 409, via_symlink.text
            assert via_symlink.json()["detail"]["code"] == SPACE_FOLDER_DUPLICATE
    finally:
        probe._stop_server(stack.server)


def test_a03_3_first_bind_default_primary_and_concurrent_set_primary(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a03-3：首绑默认主；并发设主后仍恰一个主（部分索引兜底核验）。"""
    stack = _setup(tmp_path, monkeypatch)
    folder_a = tmp_path / "folders" / "a"
    folder_b = tmp_path / "folders" / "b"
    folder_c = tmp_path / "folders" / "c"
    for folder in (folder_a, folder_b, folder_c):
        folder.mkdir(parents=True)
    try:
        with _client(stack) as c:
            space = c.post("/v1/spaces", json={"name": "设主空间"})
            space_id = space.json()["id"]
            bind_a = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder_a)}
            )
            assert bind_a.status_code == 200, bind_a.text
            assert bind_a.json()["is_primary"] is True  # 首绑默认主
            folder_a_id = bind_a.json()["id"]
            bind_b = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder_b)}
            )
            folder_b_id = bind_b.json()["id"]
            assert bind_b.json()["is_primary"] is False
            bind_c = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder_c)}
            )
            folder_c_id = bind_c.json()["id"]

            # 并发设主（B、C 两线程同时切换）：结果恰一个主、主必为其一
            outcomes: list[int] = []

            def _set_primary(folder_id: str) -> None:
                with _client(stack) as worker:
                    outcome = worker.post(
                        f"/v1/spaces/{space_id}/folders/{folder_id}/primary"
                    )
                    outcomes.append(outcome.status_code)

            threads = [
                threading.Thread(target=_set_primary, args=(fid,))
                for fid in (folder_b_id, folder_c_id)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            assert all(code in (200, 409) for code in outcomes), outcomes

        with sqlite3.connect(stack.platform_db) as conn:
            primaries = conn.execute(
                "SELECT id FROM business_space_folder"
                " WHERE space_id=? AND device_id=? AND is_primary=1",
                (space_id, DEVICE_ID),
            ).fetchall()
        assert len(primaries) == 1  # 恰一个主（部分索引 uq_space_primary 兜底）
        assert primaries[0][0] in (folder_b_id, folder_c_id)

        # 存储层兜底核验：同（space, device）再插一行 is_primary=1 必撞部分索引
        with sqlite3.connect(stack.platform_db) as conn:
            with pytest.raises(sqlite3.IntegrityError):
                conn.execute(
                    "INSERT INTO business_space_folder"
                    " (id, space_id, path, real_path, alias, mode, is_primary, device_id,"
                    "  added_at) VALUES ('fldprobe', ?, '/x', '/x', NULL, 'readwrite',"
                    " 1, ?, '2026-11-23T00:00:00+00:00')",
                    (space_id, DEVICE_ID),
                )
                conn.commit()
        # set_primary 正常切换：指定 A 后 A 为主、原主清位
        with _client(stack) as c:
            back_to_a = c.post(f"/v1/spaces/{space_id}/folders/{folder_a_id}/primary")
            assert back_to_a.status_code == 200, back_to_a.text
            assert back_to_a.json()["is_primary"] is True
            listed = c.get(f"/v1/spaces/{space_id}/folders").json()["folders"]
            assert [row["is_primary"] for row in listed].count(True) == 1
    finally:
        probe._stop_server(stack.server)


def test_a03_4_unbind_blocked_by_execution_root_occupation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a03-4：解绑被执行根指向的目录→列占用会话并 409；主文件夹先指定新主；磁盘保留。"""
    stack = _setup(tmp_path, monkeypatch)
    folder_main = tmp_path / "folders" / "main"
    folder_extra = tmp_path / "folders" / "extra"
    folder_new_main = tmp_path / "folders" / "newmain"
    for folder in (folder_main, folder_extra, folder_new_main):
        folder.mkdir(parents=True)
    try:
        with _client(stack) as c:
            space = c.post("/v1/spaces", json={"name": "解绑空间"})
            space_id = space.json()["id"]
            main = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder_main)}
            ).json()
            extra = c.post(
                f"/v1/spaces/{space_id}/folders", json={"real_path": str(folder_extra)}
            ).json()

            _agent_id, s1 = _official_session(c, "占用会话")
            bound = _bind_session(stack, "占用会话", s1, space_id)
            assert Path(bound["execution_root"]) == folder_main.resolve()

            # 主文件夹解绑未先指定新主 → SPACE_PRIMARY_REQUIRED
            rejected_primary = c.delete(
                f"/v1/spaces/{space_id}/folders/{main['id']}"
            )
            assert rejected_primary.status_code == 409, rejected_primary.text
            assert rejected_primary.json()["detail"]["code"] == SPACE_PRIMARY_REQUIRED

            # 换主后原主仍被执行根占用 → SPACE_FOLDER_IN_USE＋占用会话清单
            new_main = c.post(
                f"/v1/spaces/{space_id}/folders",
                json={"real_path": str(folder_new_main)},
            ).json()
            switch = c.post(f"/v1/spaces/{space_id}/folders/{new_main['id']}/primary")
            assert switch.status_code == 200, switch.text
            rejected_occupied = c.delete(f"/v1/spaces/{space_id}/folders/{main['id']}")
            assert rejected_occupied.status_code == 409, rejected_occupied.text
            detail = rejected_occupied.json()["detail"]
            assert detail["code"] == SPACE_FOLDER_IN_USE
            assert detail["occupied_by"] == [s1]

            # 未被占用的附加文件夹可解绑；磁盘文件保留；其他会话快照不动
            freed = c.delete(f"/v1/spaces/{space_id}/folders/{extra['id']}")
            assert freed.status_code == 200, freed.text
            assert folder_extra.is_dir()  # 磁盘文件保留（US-CLI-15）
            assert stack.manager.resolve_execution_root(
                _product_workspace_id("占用会话")
            ) == folder_main.resolve()
    finally:
        probe._stop_server(stack.server)


def test_a03_5_bv1_org_space_local_folder_execution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """a03-5（BV-1 补验）：组织空间绑定本机文件夹并执行会话。

    enterprise.md §3.1 交互行内核半边：组织空间（云端元数据缓存行）绑定本机
    文件夹 → 官方会话关联该空间 → 真实 chat 执行（仿真上游）→ 会话执行根=
    本机主文件夹、计费主体输入=（organization, org_id）（复用阶段 4
    resolveSubject 断言口径：主体由空间归属决定，不由本地自报）。
    """
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.api.device import build_device_router
    from uwork_kernel.platform.db import init_databases
    from uwork_kernel.platform.identity import ticket_middleware_entry

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "data-root" / "accounts" / ACCOUNT
    init_databases(account_dir)
    org_id = "org-bv1-0001"
    org_space_id = "orgspace00001"
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute(
            "INSERT INTO business_space"
            " (id, owner_type, owner_id, name, kind, default_session_id, status,"
            "  folder_limit, cloud_version, synced_at, created_at, updated_at)"
            " VALUES (?, 'organization', ?, '组织共享空间', 'normal', NULL, 'active',"
            "  16, 3, '2026-11-23T00:00:00+00:00', '2026-11-23T00:00:00+00:00',"
            "  '2026-11-23T00:00:00+00:00')",
            (org_space_id, org_id),
        )
        conn.commit()

    probe._UPSTREAM_CALLS.clear()
    upstream = probe._start_server(probe._build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{account_dir / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(account_dir)),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[probe.ProbedCredential],
    )
    app.include_router(build_device_router())  # 设备登记通道（build_app 同面）
    spaces_manager = SpaceWorkspaceManager(account_dir)
    app.include_router(build_spaces_router(spaces_manager))
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    local_folder = tmp_path / "org-local" / "政务材料"
    local_folder.mkdir(parents=True)
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=60) as c:
            dev = c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": DEVICE_ID,
                    "public_key_fingerprint": "ab" * 32,
                },
            )
            assert dev.status_code == 200, dev.text

            # 组织空间绑定本机文件夹（§8.8：绑定在账号设备维度，本机路径）
            bound_folder = c.post(
                f"/v1/spaces/{org_space_id}/folders",
                json={"real_path": str(local_folder)},
            )
            assert bound_folder.status_code == 200, bound_folder.text
            assert bound_folder.json()["is_primary"] is True

            # 官方会话关联组织空间 → 执行根=本机主文件夹；会话带仿真模型配置
            agent = c.post("/agent/", json={"name": "agent-bv1"})
            agent_id = agent.json()["agent_id"]
            probe._READ_TARGET = str(local_folder / "材料.txt")
            Path(probe._READ_TARGET).write_text("组织空间本机执行根材料", encoding="utf-8")
            cred = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "uwork_probe_credential",
                        "api_key": "sk-bv1",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            session = c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "name": "BV-1 会话",
                    "workspace_id": _product_workspace_id("BV-1 会话"),
                    "chat_model_config": {
                        "type": "uwork_probe_credential",
                        "credential_id": cred.json()["credential_id"],
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            prepared = spaces_manager.prepare_session_binding(
                org_space_id,
                owner_key=_product_workspace_id("BV-1 会话"),
                workspace_id=_product_workspace_id("BV-1 会话"),
            )
            binding = spaces_manager.bind_prepared(session_id, prepared)
            assert Path(binding.execution_root) == local_folder.resolve()

            # 真实 chat 执行（仿真上游：模型→Read 工具→模型）
            chat = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": probe._user_text("请读取我的政务材料文件并总结。"),
                },
            )
            assert chat.status_code == 200, chat.text
            calls = probe._wait_calls(
                lambda cs: len([x for x in cs if x["kind"] == "first"]) >= 1
                and len([x for x in cs if x["kind"] == "final"]) >= 1,
                40,
                "BV-1 会话执行（模型→工具→模型）",
            )
            assert [x["kind"] for x in calls].index("first") < [
                x["kind"] for x in calls
            ].index("final")

            # 计费主体输入断言（阶段 4 resolveSubject 口径：主体=空间归属）
            with sqlite3.connect(account_dir / "platform.db") as conn:
                owner = conn.execute(
                    "SELECT owner_type, owner_id FROM business_space WHERE id=?",
                    (org_space_id,),
                ).fetchone()
                still = conn.execute(
                    "SELECT execution_root FROM business_space_session WHERE session_id=?",
                    (session_id,),
                ).fetchone()
            assert owner == ("organization", org_id)  # 消耗记组织主体（输入口径）
            assert Path(str(still[0])) == local_folder.resolve()  # 执行根未漂移
    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)

# —— 会话迁移下线守护（2026-11-29 用户裁定：US-CLI-17 / REQ-WORKSPACE-07 整链下线）——


async def test_retired_session_migrate_endpoint_is_gone(tmp_path: Path) -> None:
    """POST /v1/sessions/{id}/migrate 已下线：路由不存在即 404，不残留 405/409 等旧语义。"""
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    app = FastAPI()
    app.include_router(build_spaces_router(SpaceWorkspaceManager(account_dir)))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://kernel"
    ) as client:
        response = await client.post(
            "/v1/sessions/s-retired/migrate", json={"target_space_id": "sp-any"}
        )

    assert response.status_code == 404, response.text


def test_retired_session_migrate_symbols_are_gone() -> None:
    """迁移的服务方法、专属错误码与路由工厂参数一并下线，不留备用分支。"""
    assert not hasattr(SpaceWorkspaceManager, "migrate_session")
    for code in ("SPACE_MIGRATE_FORBIDDEN", "SPACE_SESSION_BUSY"):
        assert code not in STATUS_BY_CODE
    parameters = inspect.signature(build_spaces_router).parameters
    assert "is_session_running" not in parameters
    assert "evict_session_workspace" not in parameters


def test_missing_device_identity_blocks_before_session_and_retry_recovers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """设备身份缺失在会话创建前置显式失败；重新登记后同一预检可重试成功。"""
    stack = _setup(tmp_path, monkeypatch)
    (stack.data_root / "device.json").unlink()

    with pytest.raises(SpaceError, match="设备身份未登记"):
        stack.manager.prepare_session_binding(
            None, owner_key="uwdraft_no_device", workspace_id="uwdraft_no_device"
        )
    with sqlite3.connect(stack.platform_db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM business_space").fetchone() == (0,)
        assert conn.execute(
            "SELECT COUNT(*) FROM business_space_session"
        ).fetchone() == (0,)

    register_locally(ACCOUNT, DEVICE_ID, "ab" * 32)
    prepared = stack.manager.prepare_session_binding(
        None, owner_key="uwdraft_no_device", workspace_id="uwdraft_no_device"
    )
    assert prepared.device_id == DEVICE_ID
    binding = stack.manager.bind_prepared("session-after-retry", prepared)
    assert binding.space_id == prepared.space_id


def test_execution_root_resolves_by_workspace_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    account_dir = tmp_path / "accounts" / "acc"
    account_dir.mkdir(parents=True)
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    init_databases(account_dir)
    manager = SpaceWorkspaceManager(account_dir)
    monkeypatch.setattr(manager, "_require_device_id", lambda: "device-1")
    prepared = manager.prepare_session_binding(
        None, owner_key="uwdraft_leader", workspace_id="uwdraft_leader"
    )
    manager.bind_prepared("session-leader", prepared)
    assert manager.resolve_execution_root("uwdraft_leader") == Path(prepared.execution_root)
    assert manager.resolve_execution_root("official-minted") is None
    with pytest.raises(SpaceError) as excinfo:
        manager.resolve_execution_root("uwdraft_missing")
    assert excinfo.value.code == SPACE_SESSION_UNBOUND


def test_repeat_bind_keeps_existing_execution_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """重复绑定不改既有 execution_root（§8.3：切主只影响之后新建的会话）。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        folder_a = tmp_path / "folders" / "a"
        folder_b = tmp_path / "folders" / "b"
        folder_a.mkdir(parents=True)
        folder_b.mkdir(parents=True)
        space = stack.manager.create_space("重复绑定空间")
        _seed_primary_folder(stack, space.id, folder_a)
        workspace_id = _product_workspace_id("重复绑定")
        prepared = stack.manager.prepare_session_binding(
            space.id, owner_key=workspace_id, workspace_id=workspace_id
        )
        binding = stack.manager.bind_prepared("session-repeat", prepared)
        assert Path(binding.execution_root) == folder_a.resolve()

        # 切主 A→B 后重试同一会话绑定：既有快照不被覆盖（§8.3）
        folder_b_id = _seed_primary_folder(stack, space.id, folder_b, primary=False)
        stack.manager.set_primary(space.id, folder_b_id)
        again = stack.manager.prepare_session_binding(
            space.id, owner_key=workspace_id, workspace_id=workspace_id
        )
        assert Path(again.execution_root) == folder_b.resolve()
        repeated = stack.manager.bind_prepared("session-repeat", again)
        assert Path(repeated.execution_root) == folder_a.resolve()
        assert repeated.space_id == binding.space_id
        with sqlite3.connect(stack.platform_db) as conn:
            (root,) = conn.execute(
                "SELECT execution_root FROM business_space_session WHERE session_id=?",
                ("session-repeat",),
            ).fetchone()
        assert Path(root) == folder_a.resolve()
        assert stack.manager.resolve_execution_root(workspace_id) == folder_a.resolve()
    finally:
        probe._stop_server(stack.server)


def test_repeat_bind_with_other_workspace_instance_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """同一会话绑到另一工作区实例显式报错，既有快照保持不变。"""
    stack = _setup(tmp_path, monkeypatch)
    try:
        folder_a = tmp_path / "folders" / "a"
        folder_a.mkdir(parents=True)
        space = stack.manager.create_space("实例冲突空间")
        _seed_primary_folder(stack, space.id, folder_a)
        workspace_id = _product_workspace_id("实例冲突")
        prepared = stack.manager.prepare_session_binding(
            space.id, owner_key=workspace_id, workspace_id=workspace_id
        )
        stack.manager.bind_prepared("session-conflict", prepared)

        other = stack.manager.prepare_session_binding(
            space.id,
            owner_key=_product_workspace_id("另一实例"),
            workspace_id=_product_workspace_id("另一实例"),
        )
        with pytest.raises(SpaceError) as excinfo:
            stack.manager.bind_prepared("session-conflict", other)
        assert excinfo.value.code == SPACE_SESSION_UNBOUND
        with sqlite3.connect(stack.platform_db) as conn:
            (bound,) = conn.execute(
                "SELECT workspace_id FROM business_space_session WHERE session_id=?",
                ("session-conflict",),
            ).fetchone()
        assert bound == workspace_id
    finally:
        probe._stop_server(stack.server)


def test_prepare_session_binding_frontloads_and_reuses_default_space(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """空间/执行根/默认空间在官方会话创建前完成；同 owner_key 重试不重复建空间。"""
    stack = _setup(tmp_path, monkeypatch)
    first = stack.manager.prepare_session_binding(
        None, owner_key="uwdraft_pre_1", workspace_id="uwdraft_pre_1"
    )
    assert first.created_default is True
    repeat = stack.manager.prepare_session_binding(
        None, owner_key="uwdraft_pre_1", workspace_id="uwdraft_pre_1"
    )
    assert repeat.space_id == first.space_id
    assert repeat.created_default is False

    binding = stack.manager.bind_prepared("session-pre-1", first)
    assert binding.space_id == first.space_id
    with sqlite3.connect(stack.platform_db) as conn:
        (owner,) = conn.execute(
            "SELECT default_session_id FROM business_space WHERE id=?",
            (first.space_id,),
        ).fetchone()
        (bound,) = conn.execute(
            "SELECT space_id FROM business_space_session WHERE session_id=?",
            ("session-pre-1",),
        ).fetchone()
    assert owner == "session-pre-1"
    assert bound == first.space_id


def test_space_owner_excludes_deleted_and_foreign_account(tmp_path: Path) -> None:
    """§3.12.3 空间归属读取：排除已删除空间与跨账号行；组织空间按 owner_type/owner_id 返回。"""
    account_dir = tmp_path / "accounts" / ACCOUNT
    init_databases(account_dir)
    db = account_dir / "platform.db"
    rows = [
        ("spacct000001", "account", ACCOUNT, None),
        ("spdel0000001", "account", ACCOUNT, "2026-12-28T00:00:00+00:00"),
        ("spfor0000001", "account", "other-account", None),
        ("sporg0000001", "organization", "org-1", None),
    ]
    with sqlite3.connect(db) as conn:
        for space_id, owner_type, owner_id, deleted_at in rows:
            org_sync = (
                (1, "2026-12-28T00:00:00+00:00") if owner_type == "organization"
                else (None, None)
            )
            conn.execute(
                "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
                " default_session_id, status, folder_limit, cloud_version, synced_at,"
                " created_at, updated_at, deleted_at)"
                " VALUES (?, ?, ?, ?, 'normal', NULL, 'active', 16, ?, ?,"
                " '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00', ?)",
                (space_id, owner_type, owner_id, f"space-{space_id}",
                 org_sync[0], org_sync[1], deleted_at),
            )
    manager = SpaceCrudManager(account_dir)
    assert manager.space_owner("spacct000001") == ("account", ACCOUNT)
    assert manager.space_owner("spdel0000001") is None
    assert manager.space_owner("spfor0000001") is None
    assert manager.space_owner("sporg0000001") == ("organization", "org-1")
    assert manager.space_owner("missing00000") is None
