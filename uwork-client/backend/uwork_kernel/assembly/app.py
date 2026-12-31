"""内核装配入口：引导运行时只开认证/设备面，账号运行时装配官方业务面。"""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from agentscope.app import create_app
from agentscope.app.message_bus import MessageBusKeys
from agentscope.app.storage import AsyncSQLAlchemyStorage
from fastapi import FastAPI

from uwork_kernel.api.attachment import build_attachment_router
from uwork_kernel.api.custom_models import build_custom_models_router
from uwork_kernel.api.delete import build_spaces_delete_router
from uwork_kernel.api.device import build_device_router
from uwork_kernel.api.environment import build_environment_router
from uwork_kernel.api.interrupt import build_interrupt_router
from uwork_kernel.api.kb import build_kb_router
from uwork_kernel.api.kb_bindings import build_kb_bindings_router
from uwork_kernel.api.local_data import LocalDataQuiesceMiddleware
from uwork_kernel.api.model_defaults import build_model_defaults_router
from uwork_kernel.api.models import build_models_router
from uwork_kernel.api.personal_preference import build_personal_preference_router
from uwork_kernel.api.proxy import build_proxy_router
from uwork_kernel.api.runtime_auth import build_runtime_auth_router
from uwork_kernel.api.spaces import build_spaces_router
from uwork_kernel.assembly.chat_routes import register_account_chat_routes
from uwork_kernel.assembly.cli import main
from uwork_kernel.assembly.connectors import build_connector_wiring
from uwork_kernel.assembly.middlewares import (
    AgentMiddlewareDeps,
    build_agent_middlewares_factory,
    build_billing_middleware_factory,
    build_dream_wiring,
)
from uwork_kernel.assembly.wiring import register_capability_routers
from uwork_kernel.assembly.workspace_instance import (
    build_workspace_id_of,
    build_workspace_manager,
)
from uwork_kernel.attachment.policy import build_attachment_assembly
from uwork_kernel.automation.api import build_automation_router
from uwork_kernel.automation.executor import OccurrenceExecutor
from uwork_kernel.automation.model_choice import (
    AutomationModelResolver,
    build_org_policy_reader,
)
from uwork_kernel.automation.runner import OccurrenceRunner
from uwork_kernel.automation.scheduler import AutomationScheduler
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.automation.surface import ScheduleSurfaceBlocker
from uwork_kernel.automation.tool import session_tool_factory
from uwork_kernel.capability.assembly import AssemblyInput, RuntimeAssembly
from uwork_kernel.capability.cli_runtime import CliRuntime
from uwork_kernel.capability.hooks_middleware import build_hooks_middleware_factory
from uwork_kernel.capability.hooks_product import ProductHooks
from uwork_kernel.capability.org import org_default
from uwork_kernel.capability.references import build_reference_directory
from uwork_kernel.capability.round import build_capability_round_factory
from uwork_kernel.capability.skill_store import SkillStore
from uwork_kernel.connector.launcher import build_indirection
from uwork_kernel.connector.runtime import ConnectorRuntime, LiveSeedList
from uwork_kernel.connector.secrets import ConnectorSecretStore
from uwork_kernel.dispatch.send import ChatSendService
from uwork_kernel.expert.sub_agent_templates import sub_agent_templates
from uwork_kernel.installer.recover import reconcile
from uwork_kernel.knowledge.base import KbRuntime, build_kb_runtime
from uwork_kernel.knowledge.hit_sources import build_hits_sink
from uwork_kernel.knowledge.jobs import build_kb_jobs_provider
from uwork_kernel.knowledge.memory import build_account_memory_wiring
from uwork_kernel.model.catalog import ModelLevelCatalog, level_map_provider
from uwork_kernel.model.config import AccountMemoryModels
from uwork_kernel.model.custom import (
    ByokAnthropicGatewayCredential,
    ByokGatewayCredential,
    ByokSystemOneCredential,
    configure_custom_models,
    configured_custom_models,
)
from uwork_kernel.model.custom_store import (
    BYOK_MODEL_PREFIX,
    CustomModelSecretStore,
    CustomModelStore,
)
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
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.platform import observability, runtime_paths
from uwork_kernel.platform.account_bootstrap import account_ready_hook
from uwork_kernel.platform.assembly_timing import TracedAgent
from uwork_kernel.platform.db import enable_engine_wal, init_databases
from uwork_kernel.platform.device import read_device_record
from uwork_kernel.platform.device_settings import (
    ComposerPreferences,
    read_composer_preferences,
)
from uwork_kernel.platform.environment import configure_environment
from uwork_kernel.platform.identity import ticket_middleware_entry
from uwork_kernel.platform.personal_preference import PersonalPreferenceStore
from uwork_kernel.platform.prompt_architecture import build_prompt_layering_factory
from uwork_kernel.platform.runtime_auth import RuntimeAuthState, configure_auth
from uwork_kernel.platform.wake_bus import WakePolicyMessageBus
from uwork_kernel.session.status_stream import TerminalStatusNotifier
from uwork_kernel.space import execution_root as space_execution_root
from uwork_kernel.space.decision_permission import (
    PermissionDecisionAudit,
    build_decision_permission_middleware_factory,
)
from uwork_kernel.space.delete_space import OfficialDeleteGateway
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.space.policy import (
    PermissionModeWhitelistFilter,
    build_space_policy_factory,
)
from uwork_kernel.transport.client import OfficialClient
from uwork_kernel.turn.auxiliary import AuxiliaryRoundService
from uwork_kernel.turn.contract import RoundContextResolver
from uwork_kernel.turn.ledger import RoundBilling
from uwork_kernel.turn.recovery import (
    OfficialRuntimeProbe,
    RoundRecoveryService,
    chain_round_services_lifespan,
)
from uwork_kernel.turn.round import RoundCloseCoordinator
from uwork_kernel.turn.settle import SettleOutboxWorker
from uwork_kernel.turn.store import PendingReplyStore
from uwork_kernel.turn.timing import build_round_timing_factory

BOOTSTRAP_DIR = "bootstrap"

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
    configure_environment(server_url)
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
    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}")
    message_bus = WakePolicyMessageBus()
    wake_gate = message_bus.wake_gate
    workspace_id_of = build_workspace_id_of(storage)
    diagnostics_sink = DiagnosticsQueue()
    kb_runtime: KbRuntime | None = None
    # 登录态经 UWORK_KERNEL_BEARER 注入（未注入＝离线透传）；轮登记/outbox 落 platform.db（§7.2）。
    billing = RoundBilling(server_url, auth_state=auth_state)
    app_state_extras: dict[str, Any] = {"billing": billing}
    # 目录下发 thinking_levels 的内存索引：/v1/models 刷新时更新，偏好中间件按模型解析档位表
    level_catalog = ModelLevelCatalog()
    pending_store: PendingReplyStore | None = None
    automation_service: AutomationService | None = None
    coordinator: RoundCloseCoordinator | None = None
    resolver: RoundContextResolver | None = None
    aux_round: AuxiliaryRoundService | None = None
    outbox_worker: SettleOutboxWorker | None = None
    personal_preference_store: PersonalPreferenceStore | None = None
    if account_id is not None:
        assert spaces_manager is not None
        pending_store = PendingReplyStore(account_dir / "platform.db")
        resolver = RoundContextResolver(spaces_manager.workspace_space_status)
        platform_db = account_dir / "platform.db"
        def _automation_model_known(model_id: str) -> bool | None:
            # 目录快照已加载时校验平台模型存在性；自定义模型按本机启用行校验
            if model_id.startswith(BYOK_MODEL_PREFIX):
                configured = configured_custom_models()
                if configured is None:
                    return None
                row = configured[0].get(model_id.removeprefix(BYOK_MODEL_PREFIX))
                return row is not None and row.enabled
            return level_catalog.knows(model_id)

        automation_service = AutomationService(
            account_dir, spaces_manager.space_owner, model_checker=_automation_model_known
        )
        status_notifier = TerminalStatusNotifier()

        def _on_terminal() -> None:
            status_notifier.notify()
            if outbox_worker is not None:
                outbox_worker.kick()

        coordinator = RoundCloseCoordinator(
            pending_store, db_path=platform_db, cloud=billing,
            on_terminal=_on_terminal,
        )
        aux_round = AuxiliaryRoundService(
            billing=billing, pending=pending_store, coordinator=coordinator,
            db_path=platform_db,
        )
        memory_registry, memory_factory = build_account_memory_wiring(
            account_dir, spaces_manager, server_url, auth_state)
        attachment_assembly = build_attachment_assembly(
            account_id, platform_db, spaces_manager, workspace_id_of
        )
        kb_runtime = build_kb_runtime(
            account_id=account_id, account_dir=account_dir, storage=storage,
            server_url=server_url, auth_state=auth_state,
            platform_db=platform_db, spaces_manager=spaces_manager,
            aux_round=aux_round,
            hits_sink=build_hits_sink(pending_store, message_bus),
        )
        decision_models = AccountMemoryModels(server_url, auth_state=auth_state)

        def decision_space_id(workspace_id: Any) -> str:
            bound = spaces_manager.workspace_space_status(workspace_id)
            return bound[0] if bound is not None else ""

        decision_permission_factory = build_decision_permission_middleware_factory(
            decision_models,
            audit=PermissionDecisionAudit(platform_db),
            space_id_of=decision_space_id,
        )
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

        # 按模型解析档位表：平台取目录 thinking_levels，BYOK 按协议参数类；无档位信息只拨开关
        def custom_row_of(rid: str) -> Any:
            return custom_store.get(rid) if custom_store is not None else None

        preference_factory = build_preference_middleware_factory(
            store, level_map_provider(level_catalog, custom_row_of))
        guard_factory = build_model_guard_middleware_factory(diagnostics_sink, guard_meta)
        rag_factory = kb_runtime.rag_factory

        assert policy_factory is not None
        personal_preference_store = PersonalPreferenceStore(account_dir)
        prompt_factory = build_prompt_layering_factory(
            personal_preference_store.injection_text
        )
    agent_middlewares: Any = None
    skill_store: SkillStore | None = None
    assembly_input: AssemblyInput | None = None
    runtime_assembly: RuntimeAssembly | None = None
    connectors: ConnectorRuntime | None = None
    custom_store: CustomModelStore | None = None
    references = None
    capability_round_factory = None
    hooks_factory = None
    product_hooks = None
    org_fetch = org_default(server_url)
    if account_id is not None:
        account_dir = runtime_paths.account_dir(account_id)
        init_databases(account_dir)
        # §3.7 启动对账：与安装前对账同一单源（两库清点＋恢复＋孤儿隔离）
        reconcile(data_root, account_dir)
        assembly_input = AssemblyInput(data_root, account_dir)
        # 首次发现已安装能力幂等初始化（仅无行时插 enabled=1；不覆盖既有显式停用）
        assembly_input.initialize_installed()
        # 官方技能分区与旧 `.mcp` 声明退役：残留不再读取，启动即清理
        space_execution_root.purge_official_skill_partitions(account_dir)
        space_execution_root.purge_legacy_mcp_files(account_dir)
        secrets_store = ConnectorSecretStore()  # C2：主进程推送的内存副本（不落盘）
        cli_secret_store = ConnectorSecretStore()  # CLI 凭证新管道（复用读面，独立内存实例）
        cli_runtime = CliRuntime(assembly_input, secret_fetch=cli_secret_store.fetch)
        cli_runtime.refresh()
        spawn_tokens, launcher = build_indirection(  # §3.18 stdio spawn-env 间接层
            secret=secret, account_id=account_id, kernel_base_url=kernel_base_url)
        references = build_reference_directory(
            assembly_input, server_url=server_url,
            token=lambda: auth_state.authorization() or "",
            secrets=secrets_store.fetch, stdio_injectable=launcher is not None)
        hooks_factory = build_hooks_middleware_factory(
            assembly_input, db_path=platform_db, references=references,
            spaces=spaces_manager)
        product_hooks = ProductHooks.from_assembly(
            assembly_input, db_path=platform_db, references=references)
        billing_factory = build_billing_middleware_factory(
            billing, pending_store, coordinator, resolver, platform_db, message_bus,
            workspace_id_of, wake_gate=wake_gate, hooks=product_hooks,
        )
        skill_store = SkillStore(
            runtime_paths.account_skills_dir(account_id), references)
        capability_round_factory = build_capability_round_factory(
            references, skill_store, db_path=platform_db, bus=message_bus,
            spaces=spaces_manager, cli_runtime=cli_runtime)
        connectors = ConnectorRuntime(basedir=account_dir, user_id=account_id,
                                      default_mcps=LiveSeedList(),
                                      secret_fetch=secrets_store.fetch,
                                      launcher=launcher)
        connectors.bootstrap(assembly_input.connector_dirs())  # 坏清单在适配器内记警告
        runtime_assembly = RuntimeAssembly(
            assembly_input, user_id=account_id, basedir=account_dir,
            connectors=connectors)
        custom_store = CustomModelStore(account_dir / "platform.db")
        secrets = CustomModelSecretStore()
        app_state_extras["custom_model_secrets"] = secrets
        configure_custom_models(custom_store, secrets)
    workspace_manager = build_workspace_manager(
        basedir=str(basedir),
        spaces_manager=spaces_manager if account_id is not None else None,
        message_bus=message_bus,
        skill_store=skill_store,
        default_mcps=connectors.default_mcps if connectors is not None else None,
    )
    traced_tools: Any = None
    connector_preheat: Any = None
    if account_id is not None and connectors is not None and pending_store is not None:
        assert attachment_assembly is not None
        assert automation_service is not None
        assert spaces_manager is not None
        connector_preheat, connector_round_factory, traced_tools = build_connector_wiring(
            connectors=connectors,
            pending=pending_store,
            bus=message_bus,
            workspace_manager=workspace_manager,
            account_id=account_id,
            attachment_tools=attachment_assembly.tools,
            workspace_id_of=workspace_id_of,
            automation_tool=session_tool_factory(
                automation_service,
                platform_db,
                space_name_of=lambda space_id: spaces_manager.get_space(space_id).name,
            ),
        )
        agent_middlewares = build_agent_middlewares_factory(AgentMiddlewareDeps(
            round_timing_factory=build_round_timing_factory(pending_store, message_bus),
            prompt_factory=prompt_factory,
            billing_factory=billing_factory,
            connector_round_factory=connector_round_factory,
            capability_round_factory=capability_round_factory,
            attachment_policy=attachment_assembly.policy,
            policy_factory=policy_factory,
            preference_factory=preference_factory,
            guard_factory=guard_factory,
            rag_factory=rag_factory,
            memory_factory=memory_factory,
            hooks_factory=hooks_factory,
            decision_permission_factory=decision_permission_factory,
        ))
    plugin_agent_dirs: list[Path] = []
    if assembly_input is not None:
        state_store = assembly_input.state
        plugin_agent_dirs = [
            directory
            for plugin_id, directory in sorted(
                assembly_input.installed_dirs("plugin").items())
            if state_store.is_enabled(plugin_id)
        ]
    component_gate = (
        (lambda plugin_id, path: assembly_input.state.is_enabled(
            f"plugin:{plugin_id}:{path}"))
        if assembly_input is not None else None
    )
    custom_templates = sub_agent_templates(
        plugin_dirs=plugin_agent_dirs, is_component_enabled=component_gate)
    app = create_app(
        storage=storage,
        message_bus=message_bus,
        workspace_manager=workspace_manager,
        knowledge_base_manager=kb_runtime.manager if kb_runtime else None,
        knowledge_parsers=kb_runtime.parsers if kb_runtime else None,
        knowledge_chunkers=kb_runtime.chunkers if kb_runtime else None,
        blob_store=kb_runtime.blob_store if kb_runtime else None,
        enable_index_worker=kb_runtime is not None,
        # 官方计时器不承载定时任务（§10.1）：调度层自持，官方作业不注册、不 reconcile
        enable_scheduler=False,
        extra_credentials=[
            GatewayCredential,
            ByokGatewayCredential,
            ByokAnthropicGatewayCredential,
            ByokSystemOneCredential,
        ],
        extra_middlewares=[ticket_middleware_entry(secret, expected_account=official_account)],
        extra_agent_middlewares=agent_middlewares,
        extra_agent_tools=traced_tools,
        custom_agent_cls=TracedAgent,
        custom_subagent_templates=custom_templates,
    )
    if kb_runtime is not None:
        kb_runtime.bind_app(app, secret=secret)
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
        assert pending_store is not None
        assert coordinator is not None
        recovery = RoundRecoveryService(
            store=pending_store,
            db_path=platform_db,
            official=OfficialRuntimeProbe(app, account_id),
            cloud=billing,
            close=coordinator,
        )
        async def _run_active(session_id: str) -> bool:
            return await message_bus.is_locked(MessageBusKeys.session_lock(session_id))

        worker = SettleOutboxWorker(
            platform_db, pending_store, billing, coordinator, run_active=_run_active
        )
        outbox_worker = worker
        app.state.round_recovery = recovery
        app.state.settle_worker = worker
        chain_round_services_lifespan(app, recovery, worker, preheat=connector_preheat)
    if account_id is not None:
        app.add_middleware(PermissionModeWhitelistFilter)
        assert spaces_manager is not None  # 账号运行时必建（上文分支）
        app.include_router(
            build_spaces_router(spaces_manager, hooks=product_hooks))
        assert memory_registry is not None
        assert aux_round is not None
        app.include_router(build_dream_wiring(
            memory_registry, spaces_manager, aux_round=aux_round))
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
                hooks=product_hooks,
            )
        )
        assert custom_store is not None
        app.include_router(
            build_custom_models_router(custom_store, app_state_extras["custom_model_secrets"])
        )
        app.include_router(build_runtime_auth_router(auth_state))
        assert personal_preference_store is not None
        app.include_router(build_personal_preference_router(personal_preference_store))
        assert pending_store is not None and coordinator is not None
        app.include_router(build_interrupt_router(pending_store, coordinator))
        official_client = OfficialClient(app, account_id, secret=secret)
        hub = register_account_chat_routes(
            app,
            account_id=account_id,
            account_dir=account_dir,
            official=official_client,
            spaces=spaces_manager,
            custom_store=custom_store,
            custom_secrets=app_state_extras["custom_model_secrets"],
            server_url=server_url,
            cloud=billing,
            close=coordinator,
            storage=app.state.storage,
            bus=message_bus,
            references=references,
            preheat=(connector_preheat.schedule if connector_preheat is not None else None),
            hooks=product_hooks,
        )
        status_notifier.attach(hub.refresh)
        status_notifier.bind_lifespan(app)
        app.include_router(
            build_attachment_router(
                account_id=account_id, db_path=account_dir / "platform.db",
                spaces=spaces_manager, official=OfficialClient(app, account_id, secret=secret),
            )
        )
        assert automation_service is not None
        model_resolver = ModelConfigResolver(
            custom_store,
            app_state_extras["custom_model_secrets"],
            server_url=server_url,
        )
        automation_send = ChatSendService(
            account_id=account_id,
            db_path=account_dir / "platform.db",
            official=official_client,
            spaces=spaces_manager,
            model_config=model_resolver,
            references=references,
            preheat=(
                connector_preheat.schedule if connector_preheat is not None else None
            ),
            hooks=product_hooks,
        )
        account_key = str(account_id)

        def _composer_prefs() -> ComposerPreferences:
            return read_composer_preferences(data_root, account_key)

        model_choice = AutomationModelResolver(
            AccountMemoryModels(server_url, auth_state=auth_state),
            space_owner=spaces_manager.space_owner,
            org_policy=build_org_policy_reader(server_url, auth_state.authorization),
            last_model=lambda: _composer_prefs().last_model_id,
        )
        runner = OccurrenceRunner(
            official=official_client,
            send=automation_send,
            pending=pending_store,
            billing=billing,
            model_choice=model_choice,
            models=model_resolver,
            default_permission=lambda: _composer_prefs().last_permission_mode,
        )
        scheduler = AutomationScheduler(
            account_dir, OccurrenceExecutor(account_dir, runner)
        )
        automation_service.set_on_changed(scheduler.kick)
        app.state.automation_scheduler = scheduler
        previous_lifespan = app.router.lifespan_context

        @asynccontextmanager
        async def _automation_lifespan(fa_app: Any) -> Any:
            async with previous_lifespan(fa_app):
                await scheduler.start()
                try:
                    yield
                finally:
                    await scheduler.stop()

        app.router.lifespan_context = _automation_lifespan
    on_ready = account_ready_hook(runtime_paths.account_dir, init_databases)
    app.include_router(
        build_proxy_router(server_url, transport=proxy_transport, on_account_ready=on_ready)
    )
    app.include_router(build_device_router())
    app.include_router(build_environment_router())
    app.include_router(build_models_router(server_url, on_overlay_refreshed=level_catalog.remember))
    if account_id is not None:
        assert kb_runtime is not None
        app.include_router(build_kb_router(kb_runtime.service))
        app.include_router(build_kb_bindings_router(kb_runtime.service))
        assert automation_service is not None
        app.include_router(build_automation_router(automation_service))
        app.include_router(build_model_defaults_router(server_url, auth_state=auth_state))
        assert assembly_input is not None
        register_capability_routers(
            app, data_root=data_root, account_dir=account_dir,
            assembly_input=assembly_input, runtime_assembly=runtime_assembly,
            connectors=connectors, secrets_store=secrets_store, launcher=launcher,
            spawn_tokens=spawn_tokens, server_url=server_url, secret=secret,
            auth_state=auth_state, org_fetch=org_fetch,
            kb_jobs_provider=build_kb_jobs_provider(kb_runtime),
            cli_runtime=cli_runtime, cli_secret_store=cli_secret_store)
    app.add_middleware(LocalDataQuiesceMiddleware)
    app.add_middleware(ScheduleSurfaceBlocker)
    app.add_middleware(observability.TraceIdMiddleware)
    observability.install_http_exception_handler(app)
    observability.install_lifespan_exception_handler(app)
    return app

# 进程入口拆分至 cli.py（GUARDRAIL-16 拆文件）；`python -m uwork_kernel.assembly.app` 不变。
if __name__ == "__main__":
    main()
