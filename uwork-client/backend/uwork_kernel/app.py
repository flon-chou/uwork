"""内核装配入口：引导运行时只开认证/设备面，账号运行时装配官方业务面。"""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager
from fastapi import FastAPI

from uwork_kernel import runtime_paths
from uwork_kernel.attachment_policy import build_attachment_assembly
from uwork_kernel.attachment_router import build_attachment_router
from uwork_kernel.billing_gate import build_billing_middleware_factory
from uwork_kernel.billing_round import GatewayCredential, RoundBilling
from uwork_kernel.capability_assembly import (
    AssemblyInput,
    _default_org_fetch,
    _default_pref_get,
    _default_pref_put,
    build_enable_disable_router,
)
from uwork_kernel.capability_registry import build_models_router
from uwork_kernel.chat_round import RoundCloseCoordinator
from uwork_kernel.chat_router import build_chat_router
from uwork_kernel.cli import load_platform_public_key, main
from uwork_kernel.custom_model_store import (
    CustomModelSecretStore,
    CustomModelStore,
    build_custom_models_router,
)
from uwork_kernel.custom_models import (
    ByokAnthropicGatewayCredential,
    ByokGatewayCredential,
    configure_custom_models,
)
from uwork_kernel.db import init_databases
from uwork_kernel.device import build_device_router, read_device_record
from uwork_kernel.dream import DreamService, build_dream_router
from uwork_kernel.expert_api import build_experts_router
from uwork_kernel.expert_sync import ExpertSync
from uwork_kernel.identity import ticket_middleware_entry
from uwork_kernel.installer_api import (
    _default_org_policy_fetch,
    build_custom_router,
    build_installer_router,
)
from uwork_kernel.installer_core import CapabilityInstaller
from uwork_kernel.interrupt import build_interrupt_router
from uwork_kernel.kb_service import KbService, build_kb_router, default_embedding_factory
from uwork_kernel.knowledge_base import KnowledgeBaseRegistry
from uwork_kernel.memory_registry import MemoryRegistry
from uwork_kernel.migration_import import build_migration_router
from uwork_kernel.model_config import ModelConfigResolver
from uwork_kernel.model_guard import (
    DiagnosticsQueue,
    DiagnosticsUploader,
    build_model_guard_middleware_factory,
)
from uwork_kernel.model_preference import (
    PreferenceStore,
    build_preference_middleware_factory,
)
from uwork_kernel.official_client import OfficialClient
from uwork_kernel.pending_reply_store import PendingReplyStore
from uwork_kernel.proxy import account_ready_hook, build_proxy_router
from uwork_kernel.rag_hooks import SessionKbAttachments, build_rag_middleware_factory
from uwork_kernel.round_contract import RoundContextResolver
from uwork_kernel.round_recovery import (
    OfficialRuntimeProbe,
    RoundRecoveryService,
    agent_id_lookup_of,
    chain_round_services_lifespan,
)
from uwork_kernel.round_timing import build_round_timing_factory
from uwork_kernel.runtime_auth import RuntimeAuthState, build_runtime_auth_router
from uwork_kernel.settle_outbox import SettleOutboxWorker
from uwork_kernel.space_policy import (
    PermissionModeWhitelistFilter,
    build_space_policy_factory,
)
from uwork_kernel.spaces import SpaceWorkspaceManager, build_spaces_router
from uwork_kernel.spaces_delete_space import (
    OfficialDeleteGateway,
    build_spaces_delete_router,
)

BOOTSTRAP_DIR = "bootstrap"


def build_app(
    data_root: Path,
    secret: bytes,
    server_url: str = "http://127.0.0.1:8080",
    proxy_transport: Any = None,
    account_id: str | None = None,
    auth_state: RuntimeAuthState | None = None,
) -> FastAPI:
    auth_state = auth_state or RuntimeAuthState.from_env()
    RoundBilling.configure_auth(auth_state)
    if account_id is None:
        engine_db = data_root / BOOTSTRAP_DIR / "engine.db"
        official_account: str | None = None
        basedir = data_root / BOOTSTRAP_DIR
        policy_factory = None
        spaces_manager: SpaceWorkspaceManager | None = None
        attachment_assembly = None
    else:
        account_dir = runtime_paths.account_dir(account_id)
        engine_db = account_dir / "engine.db"
        official_account = account_id
        basedir = account_dir
        spaces_manager = SpaceWorkspaceManager(account_dir)
        # 泳道 a（T-a04；§8.4/§8.5）：空间策略工厂，按会话解析执行根/附加文件夹
        policy_factory = build_space_policy_factory(spaces_manager.policy_inputs)
    engine_db.parent.mkdir(parents=True, exist_ok=True)
    message_bus = InMemoryMessageBus()
    # —— 泳道 c 产品中间件挂接段（T-c02/T-c05/T-c08；§9.3/§9.5/§8.12；只追加）——
    diagnostics_sink = DiagnosticsQueue()
    kb_registry: KnowledgeBaseRegistry | None = None
    kb_service: KbService | None = None
    # —— 轮次计费内核半边（Task 4；§5.5/§5.6/设计 §8.3/§11）——
    # 登录态经 UWORK_KERNEL_BEARER 注入（未注入＝开发/离线透传）；轮登记由
    # business_pending_reply 承担（§7.2），pending/outbox 落账号 platform.db。
    billing = RoundBilling(server_url, auth_state=auth_state)
    app_state_extras: dict[str, Any] = {"billing": billing}
    pending_store: PendingReplyStore | None = None
    coordinator: RoundCloseCoordinator | None = None
    resolver: RoundContextResolver | None = None
    if account_id is not None:
        # 轮生命周期装配（Task 4；R-6）：pending/coordinator/resolver 共享单例
        assert spaces_manager is not None
        pending_store = PendingReplyStore(account_dir / "platform.db")
        resolver = RoundContextResolver(spaces_manager.session_space_status)
        platform_db = account_dir / "platform.db"
        coordinator = RoundCloseCoordinator(pending_store, db_path=platform_db, cloud=billing)
        billing_factory = build_billing_middleware_factory(
            billing, pending_store, coordinator, resolver, platform_db
        )
        # 附件域装配（Task 8；§13.5）：read_attachment 工具＋每轮权限注入
        attachment_assembly = build_attachment_assembly(account_id, platform_db, spaces_manager)
        # 嵌入工厂＝云嵌入经模型网关（Q-7）；网关凭证接线后替换为网关实例工厂
        kb_registry = KnowledgeBaseRegistry(
            account_dir / "knowledge_bases" / "index",
            default_embedding_factory,
        )
        kb_service = KbService(account_dir, kb_registry)
        store = PreferenceStore(account_dir / "platform.db", account_id)

        def guard_meta(model_name: str) -> dict[str, object]:
            pref = store.current_preference(model_name)
            expected = None
            if pref is not None:
                if pref.thinking is not None:
                    expected = pref.thinking
                elif pref.level is not None:
                    expected = pref.level != "off"
            return {
                "model": model_name,
                "channel": "",
                "expected_thinking": expected,
            }

        preference_factory = build_preference_middleware_factory(store)
        guard_factory = build_model_guard_middleware_factory(diagnostics_sink, guard_meta)
        # T-c08：RAG 挂接（agentic 模式；与记忆中间件同点）——挂接清单内存态，
        # 会话挂库端点/界面接线由统筹落（§8.13 /v1/kb 面就绪）
        kb_attachments = SessionKbAttachments()

        assert kb_service is not None

        def kb_meta_of(kb_id: str) -> dict[str, Any]:
            view = next(
                (k for k in kb_service.list_kbs() if k["kb_id"] == kb_id), None
            )
            if view is None:
                return {"name": kb_id, "collection": f"kb_{kb_id}",
                        "embedding_model": "", "dimensions": 1}
            return {
                "name": view["name"],
                "collection": view["collection"],
                "embedding_model": view["embedding_model"],
                "dimensions": view["dimensions"],
            }

        rag_factory = build_rag_middleware_factory(kb_registry, kb_meta_of, kb_attachments)

        # 泳道 a 工厂与本段同分支（account_id 非 None）——窄化供合成调用
        assert policy_factory is not None

        async def extra_agent_middlewares(
            user_id: str,
            agent_id: str,
            session_id: str,
            workspace: Any = None,
        ) -> list[Any]:
            middlewares: list[Any] = []
            # 中间件顺序（§8.4/§13.5；五轮反馈计时首位）：round_timing（outermost
            # 包住全链，净执行时长挂起不计）→billing→附件权限注入→空间策略→偏好
            # →模型守卫→RAG；policy 工厂签名多收 workspace，其余工厂三参
            middlewares.extend(
                await build_round_timing_factory(pending_store)(user_id, agent_id, session_id)
            )
            middlewares.extend(await billing_factory(user_id, agent_id, session_id))
            middlewares.extend(await attachment_assembly.policy(user_id, agent_id, session_id))
            middlewares.extend(await policy_factory(user_id, agent_id, session_id, workspace))
            middlewares.extend(await preference_factory(user_id, agent_id, session_id))
            middlewares.extend(await guard_factory(user_id, agent_id, session_id))
            middlewares.extend(await rag_factory(user_id, agent_id, session_id))
            return middlewares

        app_state_extras["kb_attachments"] = kb_attachments
        agent_middlewares: Any = extra_agent_middlewares
    else:
        agent_middlewares = None
    skill_paths: list[str] | None = None
    assembly_input: AssemblyInput | None = None
    custom_store: CustomModelStore | None = None
    if account_id is not None:
        account_dir = runtime_paths.account_dir(account_id)
        init_databases(account_dir)
        assembly_input = AssemblyInput(data_root, account_dir)
        skill_paths = [str(d) for d in assembly_input.build()] or None
        custom_store = CustomModelStore(account_dir / "platform.db")
        app_state_extras["custom_model_secrets"] = CustomModelSecretStore()
        configure_custom_models(
            custom_store, cast(CustomModelSecretStore, app_state_extras["custom_model_secrets"])
        )
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=message_bus,
        # T-b04：新工作区以启用集播种（P-10 核证：种子仅初始播种面，停用走分区撤销）
        workspace_manager=LocalWorkspaceManager(
            basedir=str(basedir), skill_paths=skill_paths
        ),
        # T-a08：产品网关凭据注册（官方公开面；模型出网只经云端模型网关）
        extra_credentials=[
            GatewayCredential,
            ByokGatewayCredential,
            ByokAnthropicGatewayCredential,
        ],
        extra_middlewares=[ticket_middleware_entry(secret, expected_account=official_account)],
        extra_agent_middlewares=agent_middlewares,
        # T8：官方 Toolkit read_attachment（账号运行时装配；引导运行时无工具）
        extra_agent_tools=(attachment_assembly.tools if attachment_assembly else None),
    )
    for key, value in app_state_extras.items():
        setattr(app.state, key, value)
    if account_id is not None:
        app.state.diagnostics_uploader = DiagnosticsUploader(
            diagnostics_sink, server_url,
            device_id=lambda: (
                entry.device_id
                if (record := read_device_record()) is not None
                and (entry := record.accounts.get(account_id)) is not None
                else None
            ),
            authorization=auth_state.authorization,
        )
        # —— 轮生命周期启动恢复与 outbox（Task 4；R-6）——
        # 仅账号运行时装配；官方 chat_service 在官方 lifespan 启动后才挂
        # app.state，故以事件链在官方 lifespan 就绪后启动、反序停止。
        assert pending_store is not None
        assert coordinator is not None
        agent_id_of = agent_id_lookup_of(account_dir)
        recovery = RoundRecoveryService(
            store=pending_store,
            db_path=platform_db,
            official=OfficialRuntimeProbe(app, account_id, agent_id_of),
            cloud=billing,
            close=coordinator,
        )
        worker = SettleOutboxWorker(platform_db, pending_store, billing, coordinator)
        app.state.round_recovery = recovery
        app.state.settle_worker = worker
        chain_round_services_lifespan(app, recovery, worker)
    if account_id is not None:
        app.add_middleware(PermissionModeWhitelistFilter)
        assert spaces_manager is not None  # 账号运行时必建（上文分支）
        app.include_router(build_spaces_router(spaces_manager))
        # 记忆注册表全进程单例：Dream 与永久删除共享（spaces_delete 关闭实例）
        memory_registry = MemoryRegistry(account_dir)
        app.include_router(
            build_dream_router(DreamService(memory_registry), spaces_manager)
        )
        # —— 任务与空间永久删除（Task 17；§8.15 端点组）——
        app.include_router(
            build_spaces_delete_router(
                account_id=account_id,
                account_dir=account_dir,
                official=OfficialDeleteGateway(
                    OfficialClient(app, account_id, secret=secret),
                    account_id,
                    storage=app.state.storage,
                ),
                cloud=billing,
                memory=memory_registry,
            )
        )
        assert custom_store is not None
        app.include_router(
            build_custom_models_router(custom_store, app_state_extras["custom_model_secrets"])
        )
        app.include_router(build_runtime_auth_router(auth_state))
        # —— 打断与聊天域产品面（Task 5/6；§8.13/§8.14）——
        # interrupt：PendingReplyStore＋coordinator 收口（R-19：不再直写旧列）
        assert pending_store is not None and coordinator is not None
        app.include_router(build_interrupt_router(pending_store, coordinator))
        app.include_router(
            build_chat_router(
                account_id=account_id,
                db_path=account_dir / "platform.db",
                official=OfficialClient(app, account_id, secret=secret),
                spaces=spaces_manager,
                models=ModelConfigResolver(
                    custom_store,
                    cast(CustomModelSecretStore, app_state_extras["custom_model_secrets"]),
                    server_url=server_url,
                ),
                cloud=billing,
                close=coordinator,
                storage=app.state.storage,
                bus=message_bus,
            )
        )
        # 附件域产品面（Task 7；§8.14 附件端点组；装配辅助内聚 builder）
        app.include_router(
            build_attachment_router(
                account_id=account_id, db_path=account_dir / "platform.db", spaces=spaces_manager
            )
        )
    # 账号目录与双库已在装配前初始化；登录成功回调只做幂等补齐
    on_ready = account_ready_hook(runtime_paths.account_dir, init_databases)
    app.include_router(
        build_proxy_router(server_url, transport=proxy_transport, on_account_ready=on_ready)
    )
    app.include_router(build_device_router())
    app.include_router(build_models_router(server_url))
    if account_id is not None:
        assert kb_service is not None
        app.include_router(build_kb_router(kb_service))
        platform_public_key = load_platform_public_key()
        assert assembly_input is not None
        app.include_router(
            build_installer_router(
                data_root,
                account_dir=account_dir,
                platform_public_key=platform_public_key,
                enabled_ids=assembly_input.enabled_ids,
            )
        )
        app.include_router(
            build_custom_router(
                CapabilityInstaller(data_root, scope="account", account_dir=account_dir),
                org_policy_fetch=_default_org_policy_fetch(server_url),
                signing_secret=secret,
            )
        )
        app.include_router(build_migration_router(data_root))
        expert_sync = ExpertSync(account_dir, data_root=data_root,
                                 platform_public_key=platform_public_key)
        app.include_router(build_experts_router(expert_sync))
        assert assembly_input is not None
        app.include_router(
            build_enable_disable_router(
                assembly_input,
                pref_get=_default_pref_get(server_url),
                pref_put=_default_pref_put(server_url),
                org_fetch=_default_org_fetch(server_url),
            )
        )
    return app


# 进程入口拆分至 cli.py（GUARDRAIL-16 拆文件）；`python -m uwork_kernel.app` 不变。
if __name__ == "__main__":
    main()
