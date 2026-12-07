"""内核装配入口：引导运行时只开认证/设备面，账号运行时装配官方业务面。"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, cast

from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus, MessageBusKeys
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager
from fastapi import FastAPI

from uwork_kernel.api.attachment import build_attachment_router
from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.api.custom_models import build_custom_models_router
from uwork_kernel.api.delete import build_spaces_delete_router
from uwork_kernel.api.device import build_device_router
from uwork_kernel.api.interrupt import build_interrupt_router
from uwork_kernel.api.kb import build_kb_router
from uwork_kernel.api.memories import build_dream_router
from uwork_kernel.api.models import build_models_router
from uwork_kernel.api.proxy import build_proxy_router
from uwork_kernel.api.runtime_auth import build_runtime_auth_router
from uwork_kernel.api.spaces import build_spaces_router
from uwork_kernel.assembly.cli import main
from uwork_kernel.assembly.wiring import register_capability_routers
from uwork_kernel.attachment.policy import build_attachment_assembly
from uwork_kernel.capability.assembly import (
    AssemblyError,
    AssemblyInput,
    LiveSeedList,
    RuntimeAssembly,
)
from uwork_kernel.capability.prefs import pref_defaults
from uwork_kernel.capability.references import build_reference_directory
from uwork_kernel.capability.round import build_capability_round_factory
from uwork_kernel.connector.launcher import build_indirection
from uwork_kernel.connector.runtime import ConnectorRuntime
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.knowledge.base import KnowledgeBaseRegistry
from uwork_kernel.knowledge.dream import DreamService
from uwork_kernel.knowledge.memory import MemoryRegistry
from uwork_kernel.knowledge.rag import SessionKbAttachments, build_rag_middleware_factory
from uwork_kernel.knowledge.service import KbService, default_embedding_factory
from uwork_kernel.model.config import ModelConfigResolver
from uwork_kernel.model.custom import (
    ByokAnthropicGatewayCredential,
    ByokGatewayCredential,
    configure_custom_models,
)
from uwork_kernel.model.custom_store import CustomModelSecretStore, CustomModelStore
from uwork_kernel.model.gateway import GatewayCredential
from uwork_kernel.model.guard import (
    DiagnosticsQueue,
    DiagnosticsUploader,
    build_model_guard_middleware_factory,
)
from uwork_kernel.model.preference import (
    PreferenceStore,
    build_preference_middleware_factory,
)
from uwork_kernel.platform import runtime_paths
from uwork_kernel.platform.account_bootstrap import account_ready_hook
from uwork_kernel.platform.db import enable_engine_wal, init_databases
from uwork_kernel.platform.device import read_device_record
from uwork_kernel.platform.identity import ticket_middleware_entry
from uwork_kernel.platform.prompt_architecture import build_prompt_layering_factory
from uwork_kernel.platform.runtime_auth import RuntimeAuthState, configure_auth
from uwork_kernel.space.delete_space import OfficialDeleteGateway
from uwork_kernel.space.execution_root import ExecutionWorkspaceManager
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.space.policy import (
    PermissionModeWhitelistFilter,
    build_space_policy_factory,
)
from uwork_kernel.transport.client import OfficialClient
from uwork_kernel.turn.admission import build_billing_middleware_factory
from uwork_kernel.turn.contract import RoundContextResolver
from uwork_kernel.turn.ledger import RoundBilling
from uwork_kernel.turn.recovery import (
    OfficialRuntimeProbe,
    RoundRecoveryService,
    agent_id_lookup_of,
    chain_round_services_lifespan,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore
from uwork_kernel.turn.timing import build_round_timing_factory

BOOTSTRAP_DIR = "bootstrap"
_LOGGER = logging.getLogger("uwork_kernel.assembly.app")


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
    configure_auth(auth_state)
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
    # engine.db 启 WAL（§1.4）：官方存储建库前后均可幂等设置，消除多进程共写阻塞
    enable_engine_wal(engine_db)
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
            billing, pending_store, coordinator, resolver, platform_db, message_bus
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
        prompt_factory = build_prompt_layering_factory()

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
            # §4.12：L0/L1 与条件化 L2 工具纪律先于能力技能注入（稳定指令前置）
            middlewares.extend(await prompt_factory(user_id, agent_id, session_id, workspace))
            middlewares.extend(await billing_factory(user_id, agent_id, session_id))
            if capability_round_factory is not None:
                middlewares.extend(
                    await capability_round_factory(user_id, agent_id, session_id, workspace))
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
    references = None
    capability_round_factory = None
    pref_get, pref_put, org_fetch = pref_defaults(server_url)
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
        references = build_reference_directory(
            assembly_input, server_url=server_url,
            token=lambda: auth_state.authorization() or "",
            secrets=secrets_store.fetch, stdio_injectable=launcher is not None)
        capability_round_factory = build_capability_round_factory(
            references, db_path=platform_db, bus=message_bus, spaces=spaces_manager)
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
    if account_id is not None and spaces_manager is not None:
        workspace_manager: Any = ExecutionWorkspaceManager(
            str(basedir),
            resolve_execution_root=lambda session_id: str(
                spaces_manager.resolve_execution_root(session_id)
            ),
            skill_paths=skill_paths,
            default_mcps=connectors.default_mcps if connectors is not None else None,
        )
    else:
        workspace_manager = LocalWorkspaceManager(
            basedir=str(basedir), skill_paths=skill_paths,
            default_mcps=connectors.default_mcps if connectors is not None else None
        )
    app = create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}"),
        message_bus=message_bus,
        workspace_manager=workspace_manager,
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
        async def _run_active(session_id: str) -> bool:
            return await message_bus.is_locked(MessageBusKeys.session_lock(session_id))

        worker = SettleOutboxWorker(
            platform_db, pending_store, billing, coordinator, run_active=_run_active
        )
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
                references=references,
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
        assert assembly_input is not None
        register_capability_routers(
            app, data_root=data_root, account_dir=account_dir,
            assembly_input=assembly_input, runtime_assembly=runtime_assembly,
            connectors=connectors, secrets_store=secrets_store, launcher=launcher,
            spawn_tokens=spawn_tokens, server_url=server_url, secret=secret,
            auth_state=auth_state, pref_get=pref_get, pref_put=pref_put, org_fetch=org_fetch)
    return app


# 进程入口拆分至 cli.py（GUARDRAIL-16 拆文件）；`python -m uwork_kernel.assembly.app` 不变。
if __name__ == "__main__":
    main()
