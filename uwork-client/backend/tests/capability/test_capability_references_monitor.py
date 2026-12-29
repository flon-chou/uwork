"""能力引用目录/本轮监控/资源适配定向测试（US-CLI-37/71/60/98；§3.19/§8.16）。

只直调产品模块与官方公开类型；安装事实写真实本地 schema，不另造契约夹具。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentscope.mcp import HttpMCPConfig, MCPClient, StdioMCPConfig
from agentscope.message import DataBlock, Msg, TextBlock, ToolCallBlock, URLSource
from agentscope.middleware import MiddlewareBase
from agentscope.model import ChatResponse
from agentscope.state import AgentState
from agentscope.tool import ToolResponse

from tests.support.schema import create_platform_schema
from uwork_kernel.capability.acting import normalized_tool_arguments
from uwork_kernel.capability.assembly import AssemblyInput
from uwork_kernel.capability.builtin_skills import builtin_skill_sources
from uwork_kernel.capability.plugin_manifest import component_capability_id
from uwork_kernel.capability.references import (
    CapabilityPart,
    ReferenceDirectory,
    ReferenceError,
    TextPart,
    validate_parts,
)
from uwork_kernel.capability.round import CapabilityRoundMiddleware
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.platform.db import init_databases
from uwork_kernel.session.store import ChatStore
from uwork_kernel.turn.resources import MonitorResources, json_documents
from uwork_kernel.turn.store import PendingReplyStore


def _install_row(db: Path, cid: str, kind: str, version: str = "1.0.0",
                 origin: str = "marketplace") -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_capability_install (id, capability_id, kind, version,"
            " origin,"
            " status, directory, archive_sha256, conflict,"
            " references_json, installed_at,"
            " scope) VALUES (?, ?, ?, ?, ?, 'installed', ?, ?, '[]', '[]',"
            " '2026-12-04T00:00:00+00:00', 'device')",
            (f"ins-{cid}", cid, kind, version, origin,
             f"capabilities/{kind}s/{cid}", "0" * 64),
        )
        conn.commit()


def _skill(root: Path, cid: str, name: str = "same") -> None:
    directory = root / "capabilities" / "skills" / cid
    directory.mkdir(parents=True)
    (directory / "capability.json").write_text(
        json.dumps({"capability_id": cid, "kind": "skill", "version": "1.0.0", "display_name": cid})
    )
    (directory / "SKILL.md").write_text(f"---\nname: {name}\ndescription: 定向\n---\n正文 {cid}")


def _connector(root: Path, cid: str) -> None:
    directory = root / "capabilities" / "connectors" / cid
    directory.mkdir(parents=True)
    (directory / "capability.json").write_text(
        json.dumps(
            {"capability_id": cid, "kind": "connector", "version": "1.0.0", "display_name": cid}
        )
    )
    (directory / "connector.json").write_text(
        json.dumps({"mcp_type": "http", "url": "http://127.0.0.1:9/mcp", "auth_type": "none"})
    )


def _standard_plugin(
    root: Path,
    cid: str,
    *,
    version: str = "1.0.0",
    skills: dict[str, str] | None = None,
    compat: dict[str, str] | None = None,
) -> None:
    """标准容器插件目录（§3.20.1）：plugin.json 1.1.0 闭包＋skills/<name>/SKILL.md。"""
    directory = root / "capabilities" / "plugins" / cid
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "capability.json").write_text(json.dumps(
        {"capability_id": cid, "kind": "plugin", "version": version, "display_name": cid}))
    plugin: dict[str, object] = {
        "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        "name": f"plugin-{cid}",
        "version": version,
    }
    if compat:
        plugin["extensions"] = {"com.uwork": {"component_compat": compat}}
    (directory / "plugin.json").write_text(json.dumps(plugin))
    for name, body in (skills or {}).items():
        skill_dir = directory / "skills" / name
        skill_dir.mkdir(parents=True, exist_ok=True)
        (skill_dir / "SKILL.md").write_text(
            f"---\nname: {name}\ndescription: d\n---\n{body}")


def _directory(
    tmp_path: Path, disabled: list[str], monkeypatch: pytest.MonkeyPatch,
    *, org_fetch: Any = None, space_id: str | None = None,
) -> ReferenceDirectory:
    """引用目录（启停取本机状态表；``disabled`` 之外无行＝启用）。"""
    data_root = tmp_path / "data"
    account = tmp_path / "account"
    account.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    init_databases(account)
    assembly = AssemblyInput(data_root, account, space_id=space_id)
    for cid in disabled:
        assembly.state.set_enabled(cid, False)
    return ReferenceDirectory(
        assembly,
        org_fetch=org_fetch or (lambda token: {}),
        token=lambda: "",
        secrets=lambda ref: "configured",
        stdio_injectable=True,
    )


def _seed_space(db: Path, space_id: str, *, owner_type: str = "account",
                owner_id: str = "account") -> None:
    with sqlite3.connect(db) as conn:
        conn.execute(
            "INSERT INTO business_space (id, owner_type, owner_id, name, kind,"
            " default_session_id, status, folder_limit, cloud_version, synced_at,"
            " created_at, updated_at) VALUES (?, ?, ?, ?, 'normal', NULL, 'active', 16,"
            " ?, ?, '2026-12-28T00:00:00+00:00', '2026-12-28T00:00:00+00:00')",
            (space_id, owner_type, owner_id, f"space-{space_id}",
             1 if owner_type == "organization" else None,
             "2026-12-28T00:00:00+00:00" if owner_type == "organization" else None))
        conn.commit()


def test_parts_validation_rejects_mismatch_and_duplicates() -> None:
    parts = [
        TextPart(type="text", text="做"),
        CapabilityPart(type="capability", capability_id="aaaaaaaaaaaa", kind="skill"),
        TextPart(type="text", text="事"),
    ]
    validate_parts("做事", parts)
    with pytest.raises(ReferenceError):
        validate_parts("做", parts)
    with pytest.raises(ReferenceError):
        validate_parts("做事", [parts[1], parts[1]])
    with pytest.raises(ReferenceError):
        validate_parts("   ", [parts[1]])


def test_plugin_selectable_without_links(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """标准插件提取后无 links/ 目录，固定目录实体＋版本约束满足→selectable。"""
    directory = _directory(tmp_path, [], monkeypatch)
    root = directory.assembly.data_root
    greet = component_capability_id("skill", "greet")
    _skill(root, greet, "greet")
    _install_row(root / "install.db", greet, "skill")
    pid = "cccccccccccc"
    _install_row(root / "install.db", pid, "plugin")
    _standard_plugin(root, pid, skills={"greet": "body"})
    assert not (root / "capabilities" / "plugins" / pid / "links").exists()

    entries = directory.resolve({})
    assert entries[greet].view["selectable"] is True
    assert entries[pid].view["selectable"] is True
    assert entries[pid].components == [greet]

    # 停用项在内核响应层隐藏：插件随之缺组件不可选。
    directory.assembly.state.set_enabled(greet, False)
    hidden = directory.resolve({})
    assert greet not in hidden
    assert hidden[pid].view["selectable"] is False
    assert hidden[pid].view["unavailable_code"] == "CAPABILITY_REFERENCE_UNAVAILABLE"


def test_plugin_component_missing_unselectable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = _directory(tmp_path, [], monkeypatch)
    root = directory.assembly.data_root
    pid = "dddddddddddd"
    _install_row(root / "install.db", pid, "plugin")
    _standard_plugin(root, pid, skills={"ghost": "body"})
    entries = directory.resolve({})
    assert entries[pid].view["selectable"] is False


def test_plugin_version_conflict_unselectable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """共享组件已装 3.0，插件要求 >=1.0 <2.0 → 冲突不可选（DEC-1 保留约束）。"""
    directory = _directory(tmp_path, [], monkeypatch)
    root = directory.assembly.data_root
    greet = component_capability_id("skill", "greet")
    _skill_dir = root / "capabilities" / "skills" / greet
    _skill_dir.mkdir(parents=True)
    (_skill_dir / "capability.json").write_text(json.dumps(
        {"capability_id": greet, "kind": "skill", "version": "3.0.0", "display_name": greet}))
    (_skill_dir / "SKILL.md").write_text("---\nname: greet\ndescription: d\n---\nbody")
    _install_row(root / "install.db", greet, "skill", "3.0.0")
    pid = "eeeeeeeeeeee"
    _install_row(root / "install.db", pid, "plugin")
    _standard_plugin(root, pid, skills={"greet": "body"},
                     compat={"skill:greet": ">=1.0 <2.0"})
    entries = directory.resolve({})
    assert entries[greet].view["selectable"] is True
    assert entries[pid].view["selectable"] is False
    assert entries[pid].view["unavailable_reason"] == "插件组件缺失、停用、未授权或版本冲突"


def test_personal_reference_not_filtered_by_org_policy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """OQ-09 反转：个人空间引用不受治理类组织策略（白名单/自定义禁用）约束。"""
    policy = {"organization": {"id": "o", "status": "active"},
              "allowed_capability_ids": [], "custom_capability_disabled": 1}
    directory = _directory(tmp_path, [], monkeypatch, org_fetch=lambda token: policy)
    root = directory.assembly.data_root
    _skill(root, "aaaaaaaaaaaa")
    _install_row(root / "install.db", "aaaaaaaaaaaa", "skill", origin="custom")
    entries = directory.resolve(policy)
    assert entries["aaaaaaaaaaaa"].view["selectable"] is True
    assert directory.policy_excluded == set()


def test_org_space_reference_requires_approval(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """组织空间引用门：白名单外能力被排除且显式引用拒 CAPABILITY_POLICY_DENIED。"""
    policy = {"organization": {"id": "o", "status": "active"},
              "allowed_capability_ids": ["bbbbbbbbbbbb"]}
    data_root = tmp_path / "data"
    directory = _directory(tmp_path, [], monkeypatch, org_fetch=lambda token: policy)
    _seed_space(directory.assembly.account_dir / "platform.db",
                "orgspace0001", owner_type="organization", owner_id="o")
    root = directory.assembly.data_root
    _skill(root, "aaaaaaaaaaaa")
    _install_row(root / "install.db", "aaaaaaaaaaaa", "skill")
    entries = directory.resolve(policy, space_id="orgspace0001")
    assert "aaaaaaaaaaaa" not in entries
    assert "aaaaaaaaaaaa" in directory.policy_excluded
    with pytest.raises(ReferenceError) as exc:
        asyncio.run(directory.validate(
            [CapabilityPart(type="capability", capability_id="aaaaaaaaaaaa", kind="skill")],
            space_id="orgspace0001"))
    assert exc.value.code == "CAPABILITY_POLICY_DENIED"
    assert data_root.exists()


def test_org_space_custom_disabled_hides_custom_origin(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    policy = {"organization": {"id": "o", "status": "active"},
              "custom_capability_disabled": 1}
    directory = _directory(tmp_path, [], monkeypatch, org_fetch=lambda token: policy)
    _seed_space(directory.assembly.account_dir / "platform.db",
                "orgspace0001", owner_type="organization", owner_id="o")
    root = directory.assembly.data_root
    _skill(root, "aaaaaaaaaaaa")
    _install_row(root / "install.db", "aaaaaaaaaaaa", "skill", origin="custom")
    personal = directory.resolve(policy)
    assert "aaaaaaaaaaaa" in personal
    org = directory.resolve(policy, space_id="orgspace0001")
    assert "aaaaaaaaaaaa" not in org
    assert "aaaaaaaaaaaa" in directory.policy_excluded


class _Spaces:
    def __init__(self, root: Path) -> None:
        self.root = root

    def policy_inputs(self, workspace_id: str) -> tuple[Path, list[str]]:
        return self.root, []


def test_monitor_resources_adapts_mcp_text_and_links_only(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    target = root / "out.txt"
    target.write_text("产物")
    folder = root / "outdir"
    folder.mkdir()
    create_platform_schema(tmp_path / "platform.db")
    resources = MonitorResources(
        "acc", tmp_path / "platform.db", "s-1", _Spaces(root), "uwdraft-x"
    )
    doc = {"uri": "https://example.com/a", "mime_type": "text/html", "text": "网页正文"}
    result = ToolResponse(
        content=[
            TextBlock(text=json.dumps(doc)),
            DataBlock(source=URLSource(url=target.as_uri(), media_type="text/plain")),
            DataBlock(source=URLSource(url=folder.as_uri(), media_type="inode/directory")),
        ]
    )
    got = resources.collect("mcp__probe__collect", {}, result, "r-1", "call-1")
    kinds = {(item["role"], item["entry_kind"]) for item in got}
    assert kinds == {("source", "website"), ("output", "file"), ("output", "directory")}
    assert json_documents("前缀文字" + json.dumps(doc)) == []
    failed = ToolResponse(content=[TextBlock(text=json.dumps(doc))], state="error")
    assert resources.collect("mcp__probe__collect", {}, failed, "r-1", "call-2") == []
    assert (
        resources.collect(
            "Bash", {}, ToolResponse(content=[TextBlock(text=str(target))]), "r-1", "call-3"
        )
        == []
    )


def test_monitor_resources_adapts_webfetch_metadata_only(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    create_platform_schema(tmp_path / "platform.db")
    resources = MonitorResources(
        "acc", tmp_path / "platform.db", "s-1", _Spaces(root), "uwdraft-x"
    )
    unsafe = ToolResponse(
        content=[TextBlock(text="# 示例\n正文")],
        metadata={"url": "https://example.com/a/b?token=1", "title": "示例标题"},
    )
    got = resources.collect(
        "WebFetch",
        {"url": "https://example.com/a/b?token=1"},
        unsafe,
        "r-1",
        "wf-1",
    )
    assert len(got) == 1
    item = got[0]
    assert (item["role"], item["origin"], item["entry_kind"]) == ("source", "web_fetch", "website")
    assert item["title"] == "示例标题"
    assert "url" not in item  # 带查询串不暴露可打开地址
    assert item["evidence"] == [
        {"reply_id": "r-1", "tool_call_id": "wf-1", "fact": "read", "state": "succeeded"}
    ]

    safe = resources.collect(
        "WebFetch",
        {},
        ToolResponse(
            content=[TextBlock(text="x")],
            metadata={"url": "https://example.com/a", "title": ""},
        ),
        "r-1",
        "wf-2",
    )
    assert safe[0]["url"] == "https://example.com/a"
    assert safe[0]["title"] == "example.com"

    with_query = resources.collect(
        "WebFetch",
        {},
        ToolResponse(
            content=[TextBlock(text="x")],
            metadata={
                "url": "https://wttr.in/Guangzhou?lang=zh",
                "title": "wttr.in — Weather Report",
            },
        ),
        "r-1",
        "wf-5",
    )
    assert with_query[0]["url"] == "https://wttr.in/Guangzhou?lang=zh"
    assert with_query[0]["title"] == "wttr.in — Weather Report"

    failed = ToolResponse(
        content=[TextBlock(text="WebFetch 失败：example.com：请求超时")],
        state="error",
        metadata={"url": "https://example.com/a", "title": "示例"},
    )
    assert resources.collect("WebFetch", {}, failed, "r-1", "wf-3") == []
    missing = ToolResponse(content=[TextBlock(text="ok")])
    assert (
        resources.collect(
            "WebFetch", {"url": "https://example.com/a"}, missing, "r-1", "wf-4"
        )
        == []
    )


def test_monitor_store_versions_and_terminal_facts(tmp_path: Path) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    store.upsert_started(
        "r-1", "s-1", billable=False, batch_state="no", admission_status="accepted"
    )
    first = store.update_monitor(
        "r-1", lambda monitor: monitor["coverage"].append({"tool_call_id": "t1"})
    )
    assert first.local_version == 2
    again = store.update_monitor(
        "r-1", lambda monitor: monitor["coverage"].append({"tool_call_id": "t1"})
    )
    assert again.local_version == 3  # 内容不同即新版本；重复同内容不递增见下
    same = store.update_monitor("r-1", lambda monitor: None)
    assert same.local_version == 3
    store.transition("r-1", run_state="terminal")
    late = store.update_monitor(
        "r-1", lambda monitor: monitor["resources"].append({"resource_id": "x"})
    )
    assert late.run_state == "terminal"
    assert json.loads(late.monitor_json)["resources"] == [{"resource_id": "x"}]


def test_truncation_clears_round_evidence_not_files(tmp_path: Path) -> None:
    from agentscope.message import Msg, TextBlock

    from uwork_kernel.attachment.grant import GrantStore
    from uwork_kernel.attachment.store import AttachmentStore
    from uwork_kernel.dispatch.recover import prune_truncated_evidence

    db = tmp_path / "platform.db"
    create_platform_schema(db)
    store = PendingReplyStore(db)
    attachments = AttachmentStore(db)
    grants = GrantStore(db)
    store.upsert_started(
        "r-victim", "s-1", billable=False, batch_state="no", admission_status="accepted"
    )
    store.upsert_started(
        "r-keep", "s-1", billable=False, batch_state="no", admission_status="accepted"
    )
    store.update_monitor("r-victim", lambda m: m["coverage"].append({"tool_call_id": "t"}))
    store.update_monitor("r-keep", lambda m: m["coverage"].append({"tool_call_id": "k"}))
    source = tmp_path / "out.txt"
    source.write_text("产物")
    tool_row, _ = attachments.register(
        "acc",
        "session",
        "s-1",
        real_path=str(source),
        device_id="dev",
        file_identity="id-tool",
        name="out.txt",
        size=3,
        mime="text/plain",
        status="ready",
        registration_origin="tool",
    )
    upload_row, _ = attachments.register(
        "acc",
        "session",
        "s-1",
        real_path=str(source),
        device_id="dev",
        file_identity="id-upload",
        name="in.txt",
        size=3,
        mime="text/plain",
        status="attached",
    )
    preview_row, _ = attachments.register(
        "acc",
        "session",
        "s-1",
        real_path=str(source),
        device_id="dev",
        file_identity="id-preview",
        name="preview.txt",
        size=3,
        mime="text/plain",
        status="ready",
        registration_origin="tool",
    )
    attachments.add_ref(
        "acc", tool_row.attachment_id, source_message_id="r-victim", source_block_id="c1"
    )
    attachments.add_ref(
        "acc", upload_row.attachment_id, source_message_id="r-keep", source_block_id="c2"
    )
    issued = grants.issue(
        account_id="acc",
        attachment_id=tool_row.attachment_id,
        operation="system_open",
        nonce="n-trunc",
        policy_version=1,
    )
    assert issued.grant_id
    messages = [
        Msg(name="a", role="assistant", content=[TextBlock(text="v")], id="r-victim"),
        Msg(name="a", role="assistant", content=[TextBlock(text="k")], id="r-keep"),
    ]
    from uwork_kernel.dispatch.recover import prune_refs

    pruned = prune_refs(attachments, "acc", "s-1", {"r-keep"})
    prune_truncated_evidence(
        db, attachments, store, "acc", "s-1", {"r-keep"}, messages, pruned
    )
    assert store.get("r-victim").monitor_json is None
    assert store.get("r-keep").monitor_json is not None
    assert attachments.get("acc", tool_row.attachment_id) is None
    assert attachments.get("acc", upload_row.attachment_id) is not None
    # 无引用的本地引用登记（工作区文件预览）不得被截断清理误删
    assert attachments.get("acc", preview_row.attachment_id) is not None
    assert source.read_text() == "产物"
    with sqlite3.connect(db) as conn:
        row = conn.execute(
            "SELECT status FROM business_attachment_grant WHERE grant_id=?", (issued.grant_id,)
        ).fetchone()
    # 登记行删除后授权经 FK 级联清除；若保留则必须为 revoked。
    assert row is None or row[0] == "revoked"


def _send_service(tmp_path: Path, directory: ReferenceDirectory) -> Any:
    from uwork_kernel.dispatch.send import ChatSendService

    return ChatSendService(
        account_id=tmp_path.name,
        db_path=directory.assembly.account_dir / "platform.db",
        official=object(),
        spaces=object(),
        model_config=object(),
        references=directory,
    )


@pytest.mark.parametrize("state", ["uninstalled", "disabled", "no_auth"])
def test_send_rejects_unavailable_reference_before_official(
    tmp_path: Path, state: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """REQ-CAPABILITY-05：发送级安全门直调真实 send，拒绝先于任何官方调用。"""
    import uuid as _uuid

    from uwork_kernel.connector.secrets import ConnectorSecretError
    from uwork_kernel.dispatch.send import SendCommand

    directory = _directory(tmp_path, [], monkeypatch)
    root = directory.assembly.data_root
    _skill(root, "aaaaaaaaaaaa")
    _install_row(root / "install.db", "aaaaaaaaaaaa", "skill")
    _connector(root, "bbbbbbbbbbbb")
    _install_row(root / "install.db", "bbbbbbbbbbbb", "connector")
    if state == "disabled":
        directory.assembly.state.set_enabled("aaaaaaaaaaaa", False)
    if state == "no_auth":
        (root / "capabilities" / "connectors" / "bbbbbbbbbbbb" / "connector.json").write_text(
            json.dumps(
                {
                    "mcp_type": "http",
                    "url": "http://127.0.0.1:9/mcp",
                    "auth_type": "bearer",
                    "headers_key_refs": {"Authorization": "secret:x"},
                }
            )
        )

        def _missing(ref: str) -> str:
            raise ConnectorSecretError("CONNECTOR_AUTHORIZATION_MISSING", "未授权")

        directory.secrets = _missing
    cid = "cccccccccccc" if state == "uninstalled" else "aaaaaaaaaaaa"
    if state == "no_auth":
        cid = "bbbbbbbbbbbb"
    service = _send_service(tmp_path, directory)
    command = SendCommand(
        client_message_id=str(_uuid.uuid4()),
        owner_type="draft",
        owner_id=str(_uuid.uuid4()),
        payload={
            "text": "做事",
            "model_id": "m-a",
            "content_parts": [
                {
                    "type": "capability",
                    "capability_id": cid,
                    "kind": "connector" if cid == "bbbbbbbbbbbb" else "skill",
                },
                {"type": "text", "text": "做事"},
            ],
        },
    )
    import asyncio

    with pytest.raises(ReferenceError) as exc:
        asyncio.run(service.send(command))
    expected = {
        "uninstalled": "CAPABILITY_NOT_INSTALLED",
        "disabled": "CAPABILITY_REFERENCE_UNAVAILABLE",
        "no_auth": "CONNECTOR_AUTHORIZATION_MISSING",
    }[state]
    assert exc.value.code == expected


class _PendingSeed(MiddlewareBase):
    """模拟计费门在 REPLY_START 后登记 pending（直调 Agent 时无 billing 中间件）。"""

    def __init__(self, store: PendingReplyStore) -> None:
        self.store = store

    async def on_reply(self, agent: Any, input_kwargs: dict[str, Any], next_handler: Any) -> Any:
        async for event in next_handler(**input_kwargs):
            if str(getattr(event, "type", "")) == "REPLY_START":
                self.store.upsert_started(
                    event.reply_id,
                    "s-1",
                    billable=False,
                    batch_state="no",
                    admission_status="accepted",
                )
            yield event


class _ModelIntercept(MiddlewareBase):
    """拦截模型调用（零外部请求）；工具执行仍走官方真实链路。"""

    def __init__(self) -> None:
        self.calls = 0

    async def on_model_call(
        self, agent: Any, input_kwargs: dict[str, Any], next_handler: Any
    ) -> Any:
        self.calls += 1
        if self.calls == 1:
            return ChatResponse(
                content=[
                    ToolCallBlock(
                        id="c1",
                        name="Skill",
                        input=json.dumps({"skill": "cap_aaaaaaaaaaaa"}),
                    )
                ],
                is_last=True,
            )
        return ChatResponse(content=[TextBlock(text="完成")], is_last=True)


def _round_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reply_id: str) -> dict[str, Any]:
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.workspace import LocalWorkspace

    directory = _directory(tmp_path, [], monkeypatch)
    root = directory.assembly.data_root
    _skill(root, "aaaaaaaaaaaa")
    _install_row(root / "install.db", "aaaaaaaaaaaa", "skill")
    _connector(root, "bbbbbbbbbbbb")
    _install_row(root / "install.db", "bbbbbbbbbbbb", "connector")
    # N-3：坏客户端真实入默认 MCP 面（不可达 HTTP），passthrough 容错有回归网。
    ws = LocalWorkspace(workdir=str(tmp_path / "ws"), default_mcps=[MCPClient(
        name="bbbbbbbbbbbb", is_stateful=False,
        mcp_config=HttpMCPConfig(url="http://127.0.0.1:9/mcp"),
    )])
    db = directory.assembly.account_dir / "platform.db"
    account = directory.assembly.account_dir.name
    store = PendingReplyStore(db)
    store.upsert_started(
        reply_id, "s-1", billable=False, batch_state="no", admission_status="accepted"
    )
    cmid = str(uuid.uuid4())
    dispatch = ChatStore(db)
    dispatch.put_prepared(
        account_id=account,
        client_message_id=cmid,
        owner_type="session",
        owner_id="s-1",
        payload_json=json.dumps(
            {
                "text": "读技能",
                "model_id": "m",
                "content_parts": [
                    {"type": "capability", "capability_id": "aaaaaaaaaaaa", "kind": "skill"},
                    {"type": "text", "text": "读技能"},
                ],
            }
        ),
    )
    dispatch.persist_session(cmid, "s-1", agent_id="a-1")
    mw = CapabilityRoundMiddleware(
        directory=directory,
        skill_store=SkillStore(directory.assembly.account_dir / "skills", directory),
        account_id=account,
        db_path=db,
        session_id="s-1",
        agent_id="a-1",
        workspace=ws,
        bus=InMemoryMessageBus(),
        spaces=_Spaces(Path(ws.workdir)),
    )
    return {
        "directory": directory,
        "ws": ws,
        "store": store,
        "mw": mw,
        "cmid": cmid,
        "db": db,
        "reply_id": reply_id,
    }


async def _run_round(env: dict[str, Any], *, deny: bool = False, ask: bool = False) -> Any:
    from agentscope.agent import Agent
    from agentscope.credential import OpenAICredential
    from agentscope.model import OpenAIChatModel
    from agentscope.permission import PermissionBehavior, PermissionRule
    from agentscope.tool import Toolkit

    intercept = _ModelIntercept()
    agent = Agent(
        name="t",
        system_prompt="s",
        model=OpenAIChatModel(
            OpenAICredential(api_key="probe", base_url="http://127.0.0.1:1"),
            model="m",
            stream=False,
        ),
        toolkit=Toolkit(tools=await env["ws"].list_tools()),
        middlewares=[_PendingSeed(env["store"]), env["mw"], intercept],
        state=AgentState(session_id="s-1"),
    )
    if deny:
        agent.state.permission_context.deny_rules["Skill"] = [
            PermissionRule(
                tool_name="Skill",
                rule_content="",
                behavior=PermissionBehavior.DENY,
                source="test",
            )
        ]
    msg = Msg(
        name="user",
        role="user",
        content=[TextBlock(text="读技能")],
        metadata={"client_message_id": env["cmid"]},
    )
    return [event async for event in agent.reply_stream(msg)], agent


def test_middleware_loaded_invoked_executed_and_denied_not_executed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env = _round_env(tmp_path, monkeypatch, "r-1")
    asyncio.run(_run_round(env))
    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    cap = monitor["capabilities"][0]
    assert cap["assembly"] == "loaded"
    assert cap["calls"][0]["state"] == "succeeded"
    assert cap["calls"][0]["executed"] is True
    env2 = _round_env(tmp_path / "deny", monkeypatch, "r-2")
    asyncio.run(_run_round(env2, deny=True))
    monitor2 = json.loads(env2["store"].get(env2["mw"].reply_id).monitor_json)
    call2 = monitor2["capabilities"][0]["calls"][0]
    assert call2["state"] == "denied"
    assert call2["executed"] is False


def test_resume_pins_version_and_allows_deny_after_disable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from agentscope.event import UserConfirmResultEvent

    env = _round_env(tmp_path, monkeypatch, "r-1")
    asyncio.run(_run_round(env))
    # S-3：能力中途停用后，续接（含拒绝决定）不得被装配硬门阻断。
    env["directory"].assembly.state.set_enabled("aaaaaaaaaaaa", False)
    asyncio.run(
        _consume(
            env["mw"].on_reply(
                _AgentShell(env),
                {"inputs": UserConfirmResultEvent(reply_id=env["mw"].reply_id, confirm_results=[])},
                _empty_next,
            )
        )
    )
    # 版本/digest 钉扎：实体变化后续接装配显式失败。
    env["directory"].assembly.state.set_enabled("aaaaaaaaaaaa", True)
    skill_md = (
        env["directory"].assembly.data_root
        / "capabilities"
        / "skills"
        / "aaaaaaaaaaaa"
        / "SKILL.md"
    )
    skill_md.write_text("---\nname: same\ndescription: 定向\n---\n改后正文")
    with pytest.raises(ReferenceError):
        asyncio.run(
            _consume(
                env["mw"].on_reply(
                    _AgentShell(env),
                    {
                        "inputs": UserConfirmResultEvent(
                            reply_id=env["mw"].reply_id, confirm_results=[]
                        )
                    },
                    _empty_next,
                )
            )
        )


class _AgentShell:
    """续接入口最小代理：仅提供 state.reply_id 与 toolkit 基面（官方公开类型）。"""

    def __init__(self, env: dict[str, Any]) -> None:
        from agentscope.tool import Toolkit

        self.state = AgentState(session_id="s-1")
        self.state.reply_context.reply_id = env["mw"].reply_id
        self.toolkit = Toolkit()
        self.name = "t"


async def _empty_next(**kwargs: Any) -> Any:
    if False:
        yield None


async def _consume(stream: Any) -> list[Any]:
    return [item async for item in stream]


def test_unrelated_broken_connector_does_not_block_referenced_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """S-2：未被引用的连接器在线发现失败不得硬阻断显式引用轮。"""
    env = _round_env(tmp_path, monkeypatch, "r-1")
    asyncio.run(_run_round(env))
    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    assert [c["capability_id"] for c in monitor["capabilities"]] == ["aaaaaaaaaaaa"]
    assert monitor["capabilities"][0]["assembly"] == "loaded"


def test_on_acting_public_normalization_repairs_raw_input_for_observation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """官方公开 Toolkit schema + json_repair 可取规范化参数，仅供观测不改执行参数。"""
    from agentscope.message import ToolCallBlock
    from agentscope.tool import Glob, Toolkit

    agent = SimpleNamespace(toolkit=Toolkit(tools=[Glob()]), state=AgentState(session_id="s-1"))
    call = ToolCallBlock(id="g1", name="Glob", input='{"pattern": "*.md"')

    arguments = asyncio.run(normalized_tool_arguments(agent, call))

    assert arguments == {"pattern": "*.md", "offset": 0}  # 官方 schema 默认值


def test_on_acting_unparseable_input_never_blocks_official_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """规范化不可得时记录覆盖缺口，但官方 next_handler 仍执行（不否决官方修复结果）。"""
    from agentscope.message import ToolCallBlock

    env = _round_env(tmp_path, monkeypatch, "r-1")
    env["mw"].reply_id = "r-1"
    call = ToolCallBlock(id="g1", name="Glob", input="{not-json")
    called = {"value": False}

    async def _result(**_kwargs: Any) -> Any:
        called["value"] = True
        yield ToolResponse(content=[TextBlock(text="ok")])

    async def drive() -> None:
        async for _ in env["mw"].on_acting(_AgentShell(env), {"tool_call": call}, _result):
            pass

    asyncio.run(drive())

    assert called["value"] is True
    monitor = json.loads(env["store"].get("r-1").monitor_json)
    assert any(
        item.get("tool_call_id") == "g1"
        and "不可安全解析" in str(item.get("reason"))
        for item in monitor["coverage"]
    )


def test_webfetch_failure_records_coverage_gap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """WebFetch 失败无资源证据时仍随投影记录覆盖缺口（§8.16.3）。"""
    from agentscope.message import ToolCallBlock

    env = _round_env(tmp_path, monkeypatch, "r-1")
    env["mw"].reply_id = "r-1"
    call = ToolCallBlock(
        id="wf1", name="WebFetch", input=json.dumps({"url": "https://example.com/"})
    )

    async def _result(**kwargs: Any) -> Any:
        yield ToolResponse(
            content=[TextBlock(text="WebFetch 失败：example.com：请求超时")],
            state="error",
        )

    async def drive() -> None:
        async for _ in env["mw"].on_acting(_AgentShell(env), {"tool_call": call}, _result):
            pass

    asyncio.run(drive())
    monitor = json.loads(env["store"].get("r-1").monitor_json)
    assert any(item.get("tool_call_id") == "wf1" for item in monitor["coverage"])


def test_relative_write_overwrite_recorded_as_modify(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """S-4：相对路径 Write 覆盖已存在文件记 modify 而非 write。"""
    from agentscope.message import ToolCallBlock

    env = _round_env(tmp_path, monkeypatch, "r-1")
    target = Path(env["ws"].workdir) / "out.txt"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("旧")
    call = ToolCallBlock(
        id="w1", name="Write", input=json.dumps({"file_path": "out.txt", "content": "新"})
    )
    env["mw"].reply_id = "r-1"
    # 官方 2.0.12 Write 仅接受绝对路径（实测拒相对）；本例以真实落盘事实＋官方
    # ToolResponse 类型验证「相对路径按执行根预判 existed」与 change 归类（S-4）。
    target.write_text("新")

    async def _result(**kwargs: Any) -> Any:
        yield ToolResponse(content=[TextBlock(text="written")])

    async def drive() -> None:
        async for _ in env["mw"].on_acting(_AgentShell(env), {"tool_call": call}, _result):
            pass

    asyncio.run(drive())
    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    outputs = [r for r in monitor["resources"] if r["role"] == "output"]
    assert outputs and outputs[0]["change"] == "modify"


def test_merge_resources_dedup() -> None:
    from uwork_kernel.turn.resources import merge_resources

    monitor: dict[str, Any] = {"resources": []}
    a = {
        "resource_id": "x",
        "role": "output",
        "evidence": [{"reply_id": "r", "tool_call_id": "c1"}],
    }
    b = {
        "resource_id": "x",
        "role": "output",
        "evidence": [{"reply_id": "r", "tool_call_id": "c2"}],
    }
    merge_resources(monitor, [a])
    merge_resources(monitor, [b])
    assert len(monitor["resources"]) == 1
    assert len(monitor["resources"][0]["evidence"]) == 2


def test_mcp_capability_awaiting_and_resume_result_attributed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """N-2：能力工具等待确认与续接终态均按映射名归属（不得误派生本轮未调用）。"""
    import sys

    from agentscope.agent import Agent
    from agentscope.credential import OpenAICredential
    from agentscope.event import ConfirmResult, UserConfirmResultEvent
    from agentscope.mcp import MCPClient
    from agentscope.model import OpenAIChatModel
    from agentscope.state import AgentState
    from agentscope.tool import Toolkit
    from agentscope.workspace import LocalWorkspace

    env = _round_env(tmp_path, monkeypatch, "r-1")
    cid = "bbbbbbbbbbbb"
    server = str(Path(__file__).with_name("_mcp_echo_server.py"))
    (env["directory"].assembly.data_root / "capabilities" / "connectors" / cid
     / "connector.json").write_text(json.dumps({
         "mcp_type": "stdio", "command": sys.executable, "args": [server], "auth_type": "none",
     }))
    ws = LocalWorkspace(workdir=str(tmp_path / "ws2"), default_mcps=[MCPClient(
        name=cid, is_stateful=True,
        mcp_config=StdioMCPConfig(command=sys.executable, args=[server]),
    )])
    env["ws"] = ws
    env["mw"].workspace = ws
    env["mw"].resources = MonitorResources(
        env["mw"].account, env["db"], "s-1", _Spaces(Path(ws.workdir)), "uwdraft-x")
    dispatch = ChatStore(env["db"])
    rec = dispatch.get(env["cmid"])
    payload = json.loads(rec.payload_json)
    payload["content_parts"] = [
        {"type": "capability", "capability_id": cid, "kind": "connector"},
        {"type": "text", "text": "回显"},
    ]
    payload["text"] = "回显"
    import sqlite3 as _sql

    with _sql.connect(env["db"]) as conn:
        conn.execute(
            "UPDATE business_chat_dispatch SET payload_json=? WHERE client_message_id=?",
            (json.dumps(payload), env["cmid"]),
        )
        conn.commit()
    tool_name = f"mcp__{cid}__echo"

    class _Intercept(MiddlewareBase):
        def __init__(self) -> None:
            self.calls = 0

        async def on_model_call(
            self, agent: Any, input_kwargs: dict[str, Any], next_handler: Any
        ) -> Any:
            self.calls += 1
            if self.calls == 1:
                return ChatResponse(content=[ToolCallBlock(id="c1", name=tool_name, input="{}")],
                                    is_last=True)
            return ChatResponse(content=[TextBlock(text="完成")], is_last=True)

    async def first() -> tuple[list[Any], Any]:
        for client in await ws.list_mcps(agent_id="a-1", session_id="s-1"):
            if client.is_stateful and not client.is_connected:
                await client.connect()
        agent = Agent(
            name="t", system_prompt="s",
            model=OpenAIChatModel(
                OpenAICredential(api_key="probe", base_url="http://127.0.0.1:1"),
                model="m", stream=False),
            toolkit=Toolkit(tools=await ws.list_tools()),
            middlewares=[_PendingSeed(env["store"]), env["mw"], _Intercept()],
            state=AgentState(session_id="s-1"),
        )
        msg = Msg(name="user", role="user", content=[TextBlock(text="回显")],
                  metadata={"client_message_id": env["cmid"]})
        return [e async for e in agent.reply_stream(msg)], agent

    events, agent = asyncio.run(first())
    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    call = monitor["capabilities"][0]["calls"][0]
    assert call["state"] == "awaiting_permission"
    assert call["executed"] is False
    confirm = next(e for e in events if str(getattr(e, "type", "")) == "REQUIRE_USER_CONFIRM")

    async def resume() -> None:
        # 官方轮末会关闭 stateful 客户端；续接装配经新工作区实例重连（产品门亦补 connect）。
        ws2 = LocalWorkspace(workdir=str(tmp_path / "ws3"), default_mcps=[MCPClient(
            name=cid, is_stateful=True,
            mcp_config=StdioMCPConfig(command=sys.executable, args=[server]),
        )])
        for client in await ws2.list_mcps(agent_id="a-1", session_id="s-1"):
            if client.is_stateful and not client.is_connected:
                await client.connect()
        env["mw"].workspace = ws2
        decision = UserConfirmResultEvent(
            reply_id=env["mw"].reply_id,
            confirm_results=[
                ConfirmResult(confirmed=True, tool_call=c) for c in confirm.tool_calls
            ],
        )
        async for _ in agent.reply_stream(decision):
            pass

    asyncio.run(resume())
    monitor2 = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    call2 = monitor2["capabilities"][0]["calls"][0]
    assert call2["state"] == "succeeded"
    assert call2["executed"] is True


def test_resume_reconnect_failure_fail_closed_deny_reachable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """N-6：续接重连/发现失败 fail-closed 快照不抛断，拒绝决定可达。"""
    import sys

    from agentscope.event import ConfirmResult, UserConfirmResultEvent
    from agentscope.mcp import MCPClient
    from agentscope.workspace import LocalWorkspace

    env = _round_env(tmp_path, monkeypatch, "r-1")
    cid = "bbbbbbbbbbbb"
    server = str(Path(__file__).with_name("_mcp_echo_server.py"))
    (env["directory"].assembly.data_root / "capabilities" / "connectors" / cid
     / "connector.json").write_text(json.dumps({
         "mcp_type": "stdio", "command": sys.executable, "args": [server], "auth_type": "none",
     }))
    ws = LocalWorkspace(workdir=str(tmp_path / "wsn6"), default_mcps=[MCPClient(
        name=cid, is_stateful=True,
        mcp_config=StdioMCPConfig(command=sys.executable, args=[server]),
    )])
    env["mw"].workspace = ws
    dispatch = ChatStore(env["db"])
    rec = dispatch.get(env["cmid"])
    payload = json.loads(rec.payload_json)
    payload["content_parts"] = [
        {"type": "capability", "capability_id": cid, "kind": "connector"},
        {"type": "text", "text": "回显"},
    ]
    payload["text"] = "回显"
    import sqlite3 as _sql

    with _sql.connect(env["db"]) as conn:
        conn.execute(
            "UPDATE business_chat_dispatch SET payload_json=? WHERE client_message_id=?",
            (json.dumps(payload), env["cmid"]),
        )
        conn.commit()
    tool_name = f"mcp__{cid}__echo"

    class _Intercept(MiddlewareBase):
        def __init__(self) -> None:
            self.calls = 0

        async def on_model_call(
            self, agent: Any, input_kwargs: dict[str, Any], next_handler: Any
        ) -> Any:
            self.calls += 1
            if self.calls == 1:
                return ChatResponse(
                    content=[ToolCallBlock(id="c1", name=tool_name, input="{}")], is_last=True)
            return ChatResponse(content=[TextBlock(text="完成")], is_last=True)

    async def first() -> tuple[list[Any], Any]:
        for client in await ws.list_mcps(agent_id="a-1", session_id="s-1"):
            if client.is_stateful and not client.is_connected:
                await client.connect()
        from agentscope.agent import Agent
        from agentscope.credential import OpenAICredential
        from agentscope.model import OpenAIChatModel
        from agentscope.state import AgentState
        from agentscope.tool import Toolkit

        agent = Agent(
            name="t", system_prompt="s",
            model=OpenAIChatModel(
                OpenAICredential(api_key="probe", base_url="http://127.0.0.1:1"),
                model="m", stream=False),
            toolkit=Toolkit(tools=await ws.list_tools()),
            middlewares=[_PendingSeed(env["store"]), env["mw"], _Intercept()],
            state=AgentState(session_id="s-1"),
        )
        msg = Msg(name="user", role="user", content=[TextBlock(text="回显")],
                  metadata={"client_message_id": env["cmid"]})
        return [e async for e in agent.reply_stream(msg)], agent

    events, agent = asyncio.run(first())
    confirm = next(e for e in events if str(getattr(e, "type", "")) == "REQUIRE_USER_CONFIRM")
    # 续接前换入不可启动命令的工作区：重连必失败 → fail-closed 快照，拒绝仍可达。
    ws_bad = LocalWorkspace(workdir=str(tmp_path / "wsn6bad"), default_mcps=[MCPClient(
        name=cid, is_stateful=True,
        mcp_config=StdioMCPConfig(command="/nonexistent-uwork-probe-binary"),
    )])
    env["mw"].workspace = ws_bad

    async def resume() -> None:
        decision = UserConfirmResultEvent(
            reply_id=env["mw"].reply_id,
            confirm_results=[
                ConfirmResult(confirmed=False, tool_call=c) for c in confirm.tool_calls
            ],
        )
        async for _ in agent.reply_stream(decision):
            pass

    asyncio.run(resume())
    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    cap = monitor["capabilities"][0]
    assert cap["assembly"] == "failed"
    assert cap["calls"][0]["state"] == "denied"
    assert cap["calls"][0]["executed"] is False


def test_default_face_filter_only_touches_disabled_connectors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """§3.19.3：默认面技能由自持目录决定，中间件只按名过滤停用连接器。"""
    from agentscope.skill import Skill

    env = _round_env(tmp_path, monkeypatch, "r-1")
    directory = env["directory"]
    skill = Skill(name="same", description="定向", dir=str(tmp_path),
                  markdown="正文", updated_at=0.0)
    base = SimpleNamespace(skills_or_loaders=[skill], mcps=[MCPClient(
        name="bbbbbbbbbbbb", is_stateful=False,
        mcp_config=HttpMCPConfig(url="http://127.0.0.1:9/mcp"))])

    assert directory.filter_default_mcps(base) is None  # 无停用连接器：不重建

    directory.assembly.state.set_enabled("bbbbbbbbbbbb", False)
    assert directory.filter_default_mcps(base) == []


def test_new_round_keeps_default_skills_untouched_without_references(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """无显式引用时中间件不改写默认面技能：可见性由自持目录有效集决定（§3.2.1）。"""
    from agentscope.skill import Skill
    from agentscope.tool import Toolkit

    env = _round_env(tmp_path, monkeypatch, "r-1")
    skill = Skill(name="same", description="定向", dir=str(tmp_path),
                  markdown="正文", updated_at=0.0)
    shell = _AgentShell(env)
    shell.toolkit = Toolkit(skills_or_loaders=[skill])

    asyncio.run(env["mw"]._assemble(shell, resume=False))

    assert shell.toolkit.tool_groups[0].skills_or_loaders == [skill]


def test_referenced_skill_replaces_its_default_entry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """显式引用的技能以 cap_<能力ID> 唯一出现：同一物化条目的原名默认项被剔除。"""
    from agentscope.tool import Toolkit

    env = _round_env(tmp_path, monkeypatch, "r-1")
    mw = env["mw"]
    bundled = [source.name for source in builtin_skill_sources()]
    default = asyncio.run(mw.skill_store.list_skills())
    assert sorted(s.name for s in default) == sorted([*bundled, "same"])
    shell = _AgentShell(env)
    shell.toolkit = Toolkit(skills_or_loaders=default)
    mw.reply_id = env["reply_id"]
    mw.selected = [{"capability_id": "aaaaaaaaaaaa", "kind": "skill"}]

    asyncio.run(mw._assemble(shell, resume=False))

    assert sorted(s.name for s in shell.toolkit.tool_groups[0].skills_or_loaders) == sorted(
        [*bundled, "cap_aaaaaaaaaaaa"])


def test_resume_after_disable_records_failed_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """续接时能力已停用：不硬阻断轮次，但监控如实登记装配失败（§3.19.3 S-3）。"""
    from agentscope.event import UserConfirmResultEvent

    env = _round_env(tmp_path, monkeypatch, "r-1")
    asyncio.run(_run_round(env))
    env["directory"].assembly.state.set_enabled("aaaaaaaaaaaa", False)

    asyncio.run(_consume(env["mw"].on_reply(
        _AgentShell(env),
        {"inputs": UserConfirmResultEvent(reply_id=env["mw"].reply_id, confirm_results=[])},
        _empty_next,
    )))

    monitor = json.loads(env["store"].get(env["mw"].reply_id).monitor_json)
    assert monitor["capabilities"][0]["assembly"] == "failed"
    assert monitor["capabilities"][0]["error_code"] == "CAPABILITY_REFERENCE_UNAVAILABLE"
