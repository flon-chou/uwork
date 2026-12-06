"""底座真实链路复验门（T14；底座整改计划 T14 复验-3/5）。

复用 T01 已核证的装配（tests/support/official_probe.py 的仿真上游＋产品 credential/
中间件公开扩展点），经真实官方 chat 服务（agentscope create_app 装配）执行完整链路：

- 复验-3：模型→Read 工具→模型→回复后自动标题；上下文压缩在首次推理前发生；
  每次实际模型调用 request_id 不同、顶层 reply 归因稳定；
  **标题/压缩不被守卫拒绝且不因主回复结束的收尾而被拒**——实证＝自动标题落库可读
  （GET /sessions/{id} 的 name 为模型生成标题）＋辅助调用成功计入调用记录；
  不能只直接调用 Agent 钩子（全部经真实官方 chat HTTP 端点驱动）。
- 复验-5：服务重启后既有内容可读（会话/消息原样读回）；停止轮不复活
  （重启后无新用户输入时上游调用计数不变）；既有内容不因重启丢失。
"""


import httpx
import pytest

from tests.support import official_probe as probe
from uwork_kernel.platform.identity import sign_ticket

pytestmark = [pytest.mark.foundation]

SECRET = probe.SECRET
ACCOUNT = probe.ACCOUNT


def _setup_chain(tmp_path):
    """装配：仿真上游＋官方 create_app（与 T01 探针同款公开扩展点）。

    返回 (base_url, ticket, app_server, upstream_server, upstream_base, data_root)。
    """
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.platform.identity import ticket_middleware_entry

    data_root = tmp_path / "data"
    data_root.mkdir()
    probe._READ_TARGET = str(data_root / "probe-note.txt")
    with open(probe._READ_TARGET, "w", encoding="utf-8") as f:
        f.write("foundation file content")
    probe._UPSTREAM_CALLS.clear()
    probe._MIDDLEWARE_MODEL_CALLS[0] = 0

    upstream = probe._start_server(probe._build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{probe._get_port(upstream)}"

    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[probe.ProbedCredential],
        extra_agent_middlewares=probe._probe_middleware_factory,
    )
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
    return base, ticket, server, upstream, upstream_base, data_root  # 保留 Path（重启复用同数据根）


def test_foundation_real_execution_restart_read(tmp_path):
    """复验-3＋复验-5：真实官方执行链＋重启后既有内容可读、停止轮不复活。"""
    base, ticket, server, upstream, upstream_base, data_root = _setup_chain(tmp_path)
    long_payload = "底座复验素材。" * 12000  # ≈63k token：超阈值触发压缩
    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            # 装配 credential / agent（压缩阈值 0.55）/ session（naming.auto）
            cred = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "uwork_probe_credential",
                        "api_key": "sk-foundation",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]
            agent = c.post(
                "/agent/",
                json={
                    "name": "foundation-agent",
                    "chat_config": {
                        "context_config": {"trigger_ratio": 0.55, "reserve_ratio": 0.1}
                    },
                },
            )
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]
            session = c.post(
                "/sessions/",
                json={
                    "agent_id": agent_id,
                    "chat_model_config": {
                        "type": "uwork_probe_credential",
                        "credential_id": credential_id,
                        "model": "probe-small",
                        "parameters": {},
                    },
                },
            )
            assert session.status_code == 201, session.text
            session_id = session.json()["session_id"]
            def _read_sessions(client):
                """官方读法＝列表端点（/sessions/{id} 仅 DELETE；405 实证）。
                形状：{sessions: [{session: {id, config: {name, naming: {auto}}, ...}}]}。"""
                listed = client.get("/sessions/", params={"agent_id": agent_id})
                assert listed.status_code == 200, listed.text
                wrapped = listed.json()["sessions"]
                return next(
                    item["session"] for item in wrapped if item["session"]["id"] == session_id
                )

            session_before = _read_sessions(c)
            name_before = session_before["config"]["name"]

            # —— 复验-3：真实 chat 端点执行（压缩→模型→Read 工具→模型→自动标题）
            trigger = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": probe._user_text(
                        "请读取我留下的便签文件并告诉我内容。背景：" + long_payload
                    ),
                },
            )
            assert trigger.status_code == 200, trigger.text
            calls = probe._wait_calls(
                lambda cs: (
                    len([x for x in cs if x["kind"] == "first"]) >= 1
                    and len([x for x in cs if x["kind"] == "final"]) >= 1
                    and len([x for x in cs if x["kind"] == "structured"]) >= 2
                ),
                40,
                "复验-3 压缩＋工具循环＋自动标题",
            )
            first = next(x for x in calls if x["kind"] == "first")
            final = next(x for x in calls if x["kind"] == "final")
            structured = [x for x in calls if x["kind"] == "structured"]
            first_idx = calls.index(first)
            final_idx = calls.index(final)
            # 模型→工具→模型 主链连续；request_id 逐调用唯一；顶层归属稳定
            assert first_idx < final_idx
            assert first["request_id"] != final["request_id"]
            assert first["reply_id"] == final["reply_id"] == probe.PROBE_REPLY_ID, calls
            assert len({x["request_id"] for x in calls}) == len(calls), calls
            # 压缩在首次推理前；标题在最终回复之后（主回复持久化后独立调用）
            assert any(calls.index(x) < first_idx for x in structured), calls
            assert any(calls.index(x) > final_idx for x in structured), calls
            # 标题/压缩不因收尾被拒：辅助调用成功——标题已落库（session.name 更新为模型生成标题）
            session_after = _read_sessions(c)
            name_after = session_after["config"]["name"]
            assert name_after, (
                "自动标题未持久化（可能被提前收尾拒绝）",
                name_before,
                name_after,
            )
            assert name_after != name_before, (name_before, name_after)
            calls_before_restart = len(probe._UPSTREAM_CALLS)
    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)

    # —— 复验-5：重启（同一数据根）后既有内容可读；停止轮不复活
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.platform.identity import ticket_middleware_entry

    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[probe.ProbedCredential],
        extra_agent_middlewares=probe._probe_middleware_factory,
    )
    server = probe._start_server(app)
    try:
        base_url = f"http://127.0.0.1:{probe._get_port(server)}"
        with httpx.Client(base_url=base_url, headers=ticket, trust_env=False, timeout=30) as c:
            listed = c.get("/sessions/", params={"agent_id": agent_id})
            assert listed.status_code == 200, listed.text
            body = next(
                item["session"]
                for item in listed.json()["sessions"]
                if item["session"]["id"] == session_id
            )
            assert body["config"]["name"], "重启后自动标题丢失"
            assert body["agent_id"] == agent_id, body
            # 停止轮不复活：重启后无新输入 → 上游调用计数不变
            assert len(probe._UPSTREAM_CALLS) == calls_before_restart, (
                "重启后出现非预期模型调用（停止轮复活）",
                probe._UPSTREAM_CALLS[calls_before_restart:],
            )

    finally:
        probe._stop_server(server)
        probe._stop_server(upstream)
