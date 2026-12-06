"""官方执行链装配探针（T01；底座整改计划 §5 T01 探针项）。

以真实官方 chat 服务（agentscope.app.create_app 装配）＋本地仿真 OpenAI 兼容上游，
运行复核 2.0.12 只读源码研究得出的公开扩展点结论（T03/T14 装配方式据此冻结）：

1. 一次用户消息触发「模型→工具→模型」连续请求（workspace 内置 Read 工具循环）；
2. 自动标题：主回复持久化之后的独立模型调用（generate_structured_output），
   best-effort、session 锁内（app/_service/_chat.py `_auto_name_session`）；
3. 上下文压缩：context 超阈值触发（agent `_compress_context_impl` 直调模型）；
4. 动态 request_id 与共同顶层归属：产品模型子类经 extra_headers 注入，
   `__call__` 与 `generate_structured_output` 两条路径逐调用生效；
5. 官方边界事实（防倒退红验）：标题/压缩调用不经过 on_model_call 中间件——
   只挂中间件的计量方案会漏记辅助调用；产品装配必须经
   `create_app(extra_credentials=...)` 注册产品 credential/模型子类
   （`CredentialFactory.register_credential` 公开面），归属经模型实例属性传递。
"""

import httpx

from tests.support import official_probe as probe
from tests.support.official_probe import (
    ACCOUNT,
    PROBE_REPLY_ID,
    SECRET,
    ProbedCredential,
    _build_fake_upstream,
    _get_port,
    _probe_middleware_factory,
    _start_server,
    _stop_server,
    _user_text,
    _wait_calls,
)
from uwork_kernel.platform.identity import sign_ticket


def test_official_execution_chain_probe(tmp_path):
    """真实官方 chat 服务：工具循环→标题→压缩；动态归属与中间件边界实证."""
    from agentscope.app import create_app
    from agentscope.app.message_bus import InMemoryMessageBus
    from agentscope.app.storage import AsyncSQLAlchemyStorage
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    from uwork_kernel.platform.identity import ticket_middleware_entry

    data_root = tmp_path / "data"
    data_root.mkdir()
    read_target = data_root / "probe-note.txt"
    read_target.write_text("probe file content", encoding="utf-8")
    probe._READ_TARGET = str(read_target)
    probe._UPSTREAM_CALLS.clear()
    probe._MIDDLEWARE_MODEL_CALLS[0] = 0

    upstream = _start_server(_build_fake_upstream())
    upstream_base = f"http://127.0.0.1:{_get_port(upstream)}"

    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{data_root / 'engine.db'}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(data_root)),
        # T03 后探针为账号运行时形态（票据绑定主体账号）
        extra_middlewares=[ticket_middleware_entry(SECRET, expected_account=ACCOUNT)],
        extra_credentials=[ProbedCredential],
        extra_agent_middlewares=_probe_middleware_factory,
    )
    server = _start_server(app)
    base = f"http://127.0.0.1:{_get_port(server)}"
    ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    try:
        with httpx.Client(base_url=base, headers=ticket, trust_env=False, timeout=30) as c:
            # 1. credential record（官方 storage；产品类型经公开注册面解析）
            cred = c.post(
                "/credential/",
                json={
                    "data": {
                        "type": "uwork_probe_credential",
                        "api_key": "sk-probe",
                        "base_url": f"{upstream_base}/v1",
                    }
                },
            )
            assert cred.status_code == 201, cred.text
            credential_id = cred.json()["credential_id"]

            # 2. agent（压缩阈值 0.55×100000：Read 大文件结果超阈值触发压缩）
            agent = c.post(
                "/agent/",
                json={
                    "name": "probe-agent",
                    "chat_config": {
                        "context_config": {
                            "trigger_ratio": 0.55,
                            "reserve_ratio": 0.1,
                        }
                    },
                },
            )
            assert agent.status_code == 201, agent.text
            agent_id = agent.json()["agent_id"]

            # 3. session（不带 name → naming.auto 生效，首个回复后自动标题）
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

            # 4. 第一轮：压缩（首次 reasoning 前，超长消息触发）→
            #    模型→Read 工具→模型→自动标题（主回复持久化之后）
            #    消息 ~60000 token：+tools(8611) 超阈值 0.55×100000=55000，
            #    压缩集（system+消息+prompt）< 100000 窗口，一次收敛。
            long_payload = "压缩探针素材。" * 12000  # 7字×3B×12000/4≈63000 token
            trigger = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": _user_text(
                        "请读取我留下的便签文件并告诉我内容。背景：" + long_payload
                    ),
                },
            )
            assert trigger.status_code == 200, trigger.text

            calls = _wait_calls(
                lambda cs: (
                    len([x for x in cs if x["kind"] == "first"]) >= 1
                    and len([x for x in cs if x["kind"] == "final"]) >= 1
                    and len([x for x in cs if x["kind"] == "structured"]) >= 2
                ),
                40,
                "第一轮压缩＋工具循环＋自动标题",
            )

            first = next(x for x in calls if x["kind"] == "first")
            final = next(x for x in calls if x["kind"] == "final")
            structured = [x for x in calls if x["kind"] == "structured"]
            first_idx = calls.index(first)
            final_idx = calls.index(final)
            # 连续模型请求（模型→工具→模型），request_id 逐调用唯一
            assert first_idx < final_idx
            assert first["request_id"] != final["request_id"]
            # 共同顶层归属：主链两条调用归属一致
            assert first["reply_id"] == final["reply_id"] == PROBE_REPLY_ID, calls
            # 压缩调用：first 之前（用户消息进 context 后、首次 reasoning 前，
            # 官方时序：Reasoning 分支内 compress_context）
            compact_candidates = [x for x in structured if calls.index(x) < first_idx]
            assert compact_candidates, ("压缩调用未发生在首次推理之前", calls)
            compact_call = compact_candidates[0]
            assert compact_call["reply_id"] == PROBE_REPLY_ID, (
                "压缩调用归属未传递",
                calls,
            )
            # 自动标题：主回复持久化之后的独立模型调用（时序在 final 之后）
            title_candidates = [x for x in structured if calls.index(x) > final_idx]
            assert title_candidates, ("标题调用未发生在最终回复之后", calls)
            title_call = title_candidates[0]
            assert title_call["reply_id"] == PROBE_REPLY_ID, (
                "标题调用归属未从模型实例属性读到",
                calls,
            )

            # 5. 压缩收敛：不循环压缩（structured 总数有限）
            assert len(structured) <= 4, ("压缩未收敛", calls)

            # 6. 第二轮：压缩后继续对话不失败
            before = len(calls)
            trigger2 = c.post(
                "/chat/",
                json={
                    "agent_id": agent_id,
                    "session_id": session_id,
                    "input": _user_text("压缩之后继续对话。"),
                },
            )
            assert trigger2.status_code == 200, trigger2.text
            calls = _wait_calls(
                lambda cs: len(cs) >= before + 1,
                40,
                "压缩后第二轮回复",
            )

            # 7. 全部调用 request_id 唯一（动态 request_id 生效）
            all_ids = [x["request_id"] for x in calls]
            assert len(all_ids) == len(set(all_ids)), calls

            # 8. 红验（官方边界事实）：标题/压缩不经 on_model_call——
            #    中间件计数只覆盖主链调用；只挂中间件会漏记辅助调用。
            main_chain = [x for x in calls if x["kind"] != "structured"]
            assert probe._MIDDLEWARE_MODEL_CALLS[0] == len(main_chain), (
                "主链调用数与中间件计数不一致",
                probe._MIDDLEWARE_MODEL_CALLS[0],
                len(main_chain),
            )
            assert len(main_chain) >= 3, calls
    finally:
        _stop_server(server)
        _stop_server(upstream)
