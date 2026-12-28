"""内核模块间接覆盖登记（GUARDRAIL-22 口径③）。

未被子域测试直接导入的源模块在此显式登记「覆盖测试＋机制」；守卫机械校验
覆盖测试的 uwork_kernel 导入闭包确实含该模块，行为覆盖由机制说明负责。
新增模块优先补直接导入测试，登记只用于确实经装配/上层模块间接覆盖的模块。
"""

from __future__ import annotations

INDIRECT: dict[str, tuple[str, str]] = {
    "uwork_kernel.assembly.chat_routes": (
        "tests/assembly/test_official_skeleton.py",
        "账号聊天路由与状态通道装配经 build_app 覆盖",
    ),
    "uwork_kernel.dispatch.binding": (
        "tests/dispatch/test_chat_send.py",
        "草稿空间绑定回填经 ChatSendService._dispatch 覆盖",
    ),
    "uwork_kernel.dispatch.history": (
        "tests/dispatch/test_chat_send.py",
        "官方历史分页读取经 send/reconcile 覆盖",
    ),
    "uwork_kernel.dispatch.reconcile": (
        "tests/dispatch/test_chat_send.py",
        "失活受理对账经 ChatSendService.read 覆盖",
    ),
    "uwork_kernel.api.custom_models": (
        "tests/model/test_custom_models.py",
        "经 build_app 装配的 /v1/custom-models 端点族（列表/新建/改/删）覆盖",
    ),
    "uwork_kernel.api.environment": (
        "tests/platform/test_device_identity.py",
        "经 build_app 装配的 PUT /v1/device/environment 端点覆盖",
    ),
    "uwork_kernel.api.interrupt": (
        "tests/turn/test_interrupt.py",
        "经 build_app 装配的 POST /v1/chat/{session_id}/interrupt 覆盖",
    ),
    "uwork_kernel.api.proxy": (
        "tests/platform/test_identity_bridge.py",
        "代理转发与账号就绪钩子经 /v1/auth、/v1/public 端点覆盖",
    ),
    "uwork_kernel.api.runtime_auth": (
        "tests/platform/test_runtime_auth.py",
        "PUT /v1/kernel/auth 换绑端点覆盖",
    ),
    "uwork_kernel.api.title": (
        "tests/session/test_session_title.py",
        "手动改名端点经 build_chat_router 注册，测试直调 PATCH /v1/sessions/{id}/title",
    ),
    "uwork_kernel.api.team": (
        "tests/session/test_chat_team.py",
        "团队详情端点经 build_chat_router 注册，测试直调 GET /v1/chat/{id}/team",
    ),
    "uwork_kernel.api.space_crud": (
        "tests/space/test_spaces.py",
        "GET /v1/spaces 与 PATCH /v1/spaces/{id} 端点覆盖",
    ),
    "uwork_kernel.api.space_folders": (
        "tests/space/test_spaces.py",
        "文件夹绑定/解绑/设主端点覆盖",
    ),
    "uwork_kernel.assembly.wiring": (
        "tests/assembly/test_official_skeleton.py",
        "register_capability_routers 经 build_app 装配覆盖",
    ),
    "uwork_kernel.attachment.extract": (
        "tests/attachment/test_attachment_tool.py",
        "附件抽取经 attachment.tool 覆盖",
    ),
    "uwork_kernel.attachment.queries": (
        "tests/attachment/test_attachment_api.py",
        "附件查询经 attachment.service / attachment.store 覆盖",
    ),
    "uwork_kernel.attachment.branch_clone": (
        "tests/session/test_chat_branch.py",
        "分支历史附件复制与消息块改写经 dispatch.branch 调用覆盖",
    ),
    "uwork_kernel.space.branch_binding": (
        "tests/session/test_chat_branch.py",
        "分支空间绑定预检与失败清理经 dispatch.branch 调用覆盖",
    ),
    "uwork_kernel.session.snapshot_support": (
        "tests/session/test_chat_snapshot.py",
        "快照安全投影辅助经 ChatSnapshotService 覆盖",
    ),
    "uwork_kernel.transport.client_support": (
        "tests/session/test_chat_snapshot.py",
        "官方客户端纯辅助经 transport.client 覆盖",
    ),
    "uwork_kernel.attachment.send": (
        "tests/dispatch/test_chat_send.py",
        "附件随消息发送经 dispatch.send 覆盖",
    ),
    "uwork_kernel.attachment.types": (
        "tests/attachment/test_attachment_content.py",
        "附件类型契约经 content/service/store 覆盖",
    ),
    "uwork_kernel.capability.org": (
        "tests/capability/test_capability_assembly.py",
        "组织策略通道经 capability.assembly 与 api.capabilities 覆盖",
    ),
    "uwork_kernel.dispatch.edit_attachments": (
        "tests/dispatch/test_chat_edit.py",
        "编辑消息的附件处理经 dispatch.edit 覆盖",
    ),
    "uwork_kernel.hitl.rules": (
        "tests/hitl/test_chat_hitl.py",
        "确认规则经 hitl.confirm 覆盖",
    ),
    "uwork_kernel.installer.views": (
        "tests/installer/test_installed_meta.py",
        "已装能力视图经 api.installer 覆盖",
    ),
    "uwork_kernel.platform.account_bootstrap": (
        "tests/platform/test_identity_bridge.py",
        "登录/注册后的账号目录与双库初始化经代理回调覆盖",
    ),
    "uwork_kernel.transport.messages": (
        "tests/transport/test_sentinel.py",
        "官方消息契约经 transport.client 覆盖",
    ),
    "uwork_kernel.turn.admission_gate": (
        "tests/turn/test_chat_round.py",
        "预检闸门经 turn.admission 的 on_reply 覆盖",
    ),
    "uwork_kernel.turn.admission_support": (
        "tests/turn/test_chat_round.py",
        "准入辅助经 turn.admission 覆盖",
    ),
}
