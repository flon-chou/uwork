"""内核装配入口：引导运行时只开认证/设备面，账号运行时装配官方业务面。"""

from __future__ import annotations

import asyncio
import logging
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
    AssemblyError,
    AssemblyInput,
    LiveSeedList,
    RuntimeAssembly,
    build_enable_disable_router,
)
from uwork_kernel.capability_prefs import pref_defaults
from uwork_kernel.capability_registry import build_models_router
from uwork_kernel.chat_round import RoundCloseCoordinator
from uwork_kernel.chat_router import build_chat_router
from uwork_kernel.cli import load_platform_public_key, main
from uwork_kernel.connector_launcher import build_indirection, build_spawn_env_router
from uwork_kernel.connector_runtime import ConnectorRuntime, connector_refresh
from uwork_kernel.connector_secrets import ConnectorSecretStore, build_connector_secrets_router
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
_LOGGER = logging.getLogger("uwork_kernel.app")


def build_app(
    data_root: Path,
    secret: bytes,
    server_url: str = "http://127.0.0.1:8080",
    proxy_transport: Any = None,
    account_id: str | None = None,
    auth_state: RuntimeAuthState | None = None,
    kernel_base_url: str | None = None,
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
        policy_factory = build_space_policy_factory(spaces_manager.policy_inputs)
    engine_db.parent.mkdir(parents=True, exist_ok=True)
    message_bus = InMemoryMessageBus()
    diagnostics_sink = DiagnosticsQueue()
    kb_registry: KnowledgeBaseRegistry | None = None
    kb_service: KbService | None = None
    # 登录态经 UWORK_KERNEL_BEARER 注入（未注入＝离线透传）；轮登记/outbox 落 platform.db（§7.2）。
    billing = RoundBilling(server_url, auth_state=auth_state)
    app_state_extras: dict[str, Any] = {"billing": billing}
    pending_store: PendingReplyStore | None = None
    coordinator: RoundCloseCoordinator | None = None
    resolver: RoundContextResolver | None = None
    if account_id is not None:
        assert spaces_manager is not None
        pending_store = PendingReplyStore(account_dir / "platform.db")
        resolver = RoundContextResolver(spaces_manager.session_space_status)
        platform_db = account_dir / "platform.db"
        coordinator = RoundCloseCoordinator(pending_store, db_path=platform_db, cloud=billing)
        billing_factory = build_billing_middleware_factory(
            billing, pending_store, coordinator, resolver, platform_db
        )
        attachment_assembly = build_attachment_assembly(account_id, platform_db, spaces_manager)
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
        # T-c08：RAG 挂接（agentic 模式，与记忆中间件同点；界面接线随 /v1/kb 面）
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
            if runtime_assembly is not None and workspace is not None:  # C2：每轮首见会话凭证注入
                await runtime_assembly.connectors.ensure_session(workspace, agent_id, session_id)
            # 顺序（§8.4/§13.5）：round_timing（outermost，挂起不计）→billing→附件→
            # 空间策略→偏好→模型守卫→RAG；policy 工厂多收 workspace，其余三参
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
    runtime_assembly: RuntimeAssembly | None = None
    connectors: ConnectorRuntime | None = None
    custom_store: CustomModelStore | None = None
    if account_id is not None:
        account_dir = runtime_paths.account_dir(account_id)
        init_databases(account_dir)
        assembly_input = AssemblyInput(data_root, account_dir)
        try:  # 装配前校验接入生产：失效 ID 记警告不全局抛错（启用/卸载面收敛，US-CLI-39）
            seeded = assembly_input.build_or_raise()
        except AssemblyError as exc:
            _LOGGER.warning("装配前校验未通过，按已装交集播种：%s", exc.message)
            seeded = assembly_input.build()
        skill_paths = LiveSeedList(str(d) for d in seeded)
        secrets_store = ConnectorSecretStore()  # C2：主进程推送的内存副本（不落盘）
        spawn_tokens, launcher = build_indirection(  # §3.18 stdio spawn-env 间接层
            secret=secret, account_id=account_id, kernel_base_url=kernel_base_url)
        connectors = ConnectorRuntime(basedir=account_dir, user_id=account_id,
                                      default_mcps=LiveSeedList(),
                                      secret_fetch=secrets_store.fetch,
                                      launcher=launcher)
        connectors.bootstrap(assembly_input.connector_dirs())  # 坏清单在适配器内记警告
        runtime_assembly = RuntimeAssembly(
            assembly_input, user_id=account_id, basedir=account_dir,
            skill_paths=skill_paths, connectors=connectors)
        custom_store = CustomModelStore(account_dir / "platform.db")
        secrets = CustomModelSecretStore()
        app_state_extras["custom_model_secrets"] = secrets
        configure_custom_models(custom_store, secrets)
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=message_bus,
        workspace_manager=LocalWorkspaceManager(
            basedir=str(basedir), skill_paths=skill_paths,
            default_mcps=connectors.default_mcps if connectors is not None else None
        ),
        extra_credentials=[
            GatewayCredential,
            ByokGatewayCredential,
            ByokAnthropicGatewayCredential,
        ],
        extra_middlewares=[ticket_middleware_entry(secret, expected_account=official_account)],
        extra_agent_middlewares=agent_middlewares,
        extra_agent_tools=(attachment_assembly.tools if attachment_assembly else None),
    )
    if runtime_assembly is not None:
        runtime_assembly.bind_manager(app.state.workspace_manager)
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
        # 官方 chat_service 在 lifespan 后才挂 app.state：事件链在 lifespan 就绪后启动、反序停止。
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
        memory_registry = MemoryRegistry(account_dir)
        app.include_router(
            build_dream_router(DreamService(memory_registry), spaces_manager)
        )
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
        pref_get, pref_put, org_fetch = pref_defaults(server_url)
        mutation_lock = asyncio.Lock()  # M2：账号级变更锁（安装/启停/卸载共享）
        app.include_router(
            build_installer_router(
                data_root,
                account_dir=account_dir,
                platform_public_key=platform_public_key,
                enabled_ids=assembly_input.enabled_ids,
                runtime=runtime_assembly,
                pref_get=pref_get,
                pref_put=pref_put,
                token_provider=lambda: auth_state.authorization() or "",
                mutation_lock=mutation_lock,
            )
        )
        app.include_router(build_custom_router(
            CapabilityInstaller(data_root, scope="account", account_dir=account_dir),
            org_policy_fetch=_default_org_policy_fetch(server_url), signing_secret=secret))
        app.include_router(build_migration_router(data_root))
        expert_sync = ExpertSync(account_dir, data_root=data_root,
                                 platform_public_key=platform_public_key)
        app.include_router(build_experts_router(expert_sync))
        assert assembly_input is not None
        app.include_router(build_connector_secrets_router(
            secrets_store, connector_dirs=assembly_input.connector_dirs,
            on_changed=connector_refresh(connectors, assembly_input.connector_dirs),
            stdio_injectable=launcher is not None))
        if launcher is not None:  # §3.18 stdio spawn-env 间接层（票据门由壳层收口）
            assert connectors is not None
            app.include_router(build_spawn_env_router(
                spawn_tokens, spawn_payload=connectors.spawn_payload))
        app.include_router(build_enable_disable_router(
            assembly_input, pref_get=pref_get, pref_put=pref_put,
            org_fetch=org_fetch, runtime=runtime_assembly,
            mutation_lock=mutation_lock))
    return app


# 进程入口拆分至 cli.py（GUARDRAIL-16 拆文件）；`python -m uwork_kernel.app` 不变。
if __name__ == "__main__":
    main()
