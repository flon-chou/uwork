"""连接器运行时注入面（§3.2.2/§3.18 D11/C2；下一轮生效）。

``default_mcps`` 仅保留 stateless http 模板（活列表，管理器新建工作区取其当前内容）；
全部 stdio 连接器（含无凭证默认连接器）由会话预热统一按会话注入：

- http：streamable-http 模板不含静态凭证，活实例经官方 ``set_runtime_headers`` 注入；
  SSE 凭证在构造时写入内存配置（官方拒 SSE 运行时头，刷新经声明重建）；已分叉会话补齐；
- stdio：不进入模板，由会话预热在锁外并行 ``connect()``（单连接器 ``op_timeout`` 硬超时）
  成功后 ``add_mcp(已连接)`` 登记（锁内只登记）；失败/超时不写声明。凭证 stdio 经启动器
  spawn 令牌取数（见 connector_launcher）；凭证更新经 ``remove_mcp`` 后重建进程取新 env；
- 声明真源＝启用目录＋启停状态表；``SpaceExecutionWorkspace.is_persistent=False``，官方
  ``.mcp`` 不持久化，运行时按工作区实例追踪已分叉会话声明（弱引用），用于同步与撤销。
失败逐项上报，不静默。
"""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Iterable
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import MCPClient
from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector import sync
from uwork_kernel.connector.directory import (
    ConnectorError,
    ConnectorSpec,
    SecretFetch,
    build_clients,
    load_specs,
)
from uwork_kernel.connector.launcher import LauncherFactory, SpawnEnvDenied
from uwork_kernel.connector.secrets import (
    CONNECTOR_AUTHORIZATION_MISSING,
    ConnectorSecretError,
    missing_key_refs,
    required_key_refs,
    runtime_headers,
)
from uwork_kernel.platform.safe_log import safe_error_name

LOGGER = logging.getLogger("uwork_kernel.connector.runtime")
CONNECTOR_SECRET_INJECTION_UNSUPPORTED = "CONNECTOR_SECRET_INJECTION_UNSUPPORTED"
CONNECTOR_OPERATION_TIMEOUT = 30.0  # 单连接器连接/注入上限；超时只放弃该连接器
# workspace → (agent_id, session_id) → 已分叉声明名集；None＝未分叉（继承 default_mcps）
DeclaredSessions = dict[tuple[str, str], set[str] | None]


def _timeout_message(op_timeout: float) -> str:
    return f"连接器操作超时（{op_timeout:g}s），已放弃本次连接/注入"


def _client_copy(client: MCPClient) -> MCPClient:
    """声明副本（与官方 default_mcps 同口径）：各工作区/会话持独立实例。"""
    return MCPClient.model_validate(client.model_dump(mode="json"))


class LiveSeedList[T](list[T]):
    """活列表（§3.18 D11）：管理器对假值列表自建副本，空列表亦维持引用（新工作区取其当前内容）。"""

    def __bool__(self) -> bool:
        return True


class ConnectorRuntime:
    """运行时连接器注入面（§3.2.2/§3.18 D11；下一轮生效）。

    http 模板经 ``default_mcps`` 继承；全部 stdio 与已分叉会话的模板补齐经公开
    ``add_mcp``/``remove_mcp`` 维护。stdio 连接在 ``add_mcp`` 前由 ``warm_connector``
    锁外连接（受单连接器 ``op_timeout`` 约束），``add_mcp`` 对已连接实例只登记不再
    连接。失败按能力收集上报，不静默。
    """

    def __init__(self, *, basedir: Path, user_id: str,
                 manager: LocalWorkspaceManager | None = None,
                 secret_fetch: SecretFetch | None = None,
                 default_mcps: list[MCPClient] | None = None,
                 launcher: LauncherFactory | None = None,
                 op_timeout: float = CONNECTOR_OPERATION_TIMEOUT) -> None:
        self.default_mcps: list[MCPClient] = default_mcps if default_mcps is not None else []
        self._secret_fetch = secret_fetch
        self._launcher = launcher
        self._op_timeout = op_timeout
        self._specs: dict[str, ConnectorSpec] = {}
        # 每 workspace 实例的会话声明跟踪（弱引用：工作区淘汰重建后自然清空）
        self._sessions: weakref.WeakKeyDictionary[LocalWorkspace, DeclaredSessions] = (
            weakref.WeakKeyDictionary()
        )
        # 已完整注入（含运行时头）的规格快照：规格变化时预热按新规格重建
        self._ready: weakref.WeakKeyDictionary[
            LocalWorkspace, dict[tuple[str, str], dict[str, ConnectorSpec]]
        ] = weakref.WeakKeyDictionary()
        self.last_apply_errors: list[dict[str, object]] = []
        self.spec_revision = 0

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        """装配回调保留（声明跟踪按工作区实例，不直接持有管理器）。"""

    @staticmethod
    def _is_stdio_credentialed(spec: ConnectorSpec) -> bool:
        return spec.mcp_type == "stdio" and bool(spec.env_key_refs or spec.headers_key_refs)

    @staticmethod
    def _is_stdio(spec: ConnectorSpec) -> bool:
        return spec.mcp_type == "stdio"

    def _build(self, specs: list[ConnectorSpec]) -> list[MCPClient]:
        override = self._launcher.override if self._launcher is not None else None
        return build_clients(
            specs, stdio_override=override,
            header_provider=lambda spec: sync.sse_headers(self, spec))

    def bootstrap(self, capability_dirs: Iterable[Path]) -> None:
        """启动播种（同步）：按交集解析并填充 http 模板活列表；坏清单记警告不阻断。"""
        try:
            eligible, errors = self._eligible(load_specs(capability_dirs))
            for problem in errors:
                LOGGER.warning("连接器启动播种跳过：%s", problem["message"])
            self.last_apply_errors = list(errors)
            self._specs = {spec.capability_id: spec for spec in eligible}
            self.default_mcps[:] = self._build(
                [spec for spec in eligible if not self._is_stdio(spec)])
        except ConnectorError as exc:
            LOGGER.warning("连接器启动播种失败：%s: %s", exc.code, exc.message)

    def _eligible(
            self, specs: list[ConnectorSpec]
    ) -> tuple[list[ConnectorSpec], list[dict[str, object]]]:
        """装配适用性判定（C2 凭证边界）：

        - stdio 声明凭证且未配置间接层（launcher 缺省）：如实上报
          CONNECTOR_SECRET_INJECTION_UNSUPPORTED，不静默注入；
        - 任一声明凭证未授权：拒绝装配并登记 CONNECTOR_AUTHORIZATION_MISSING
          （不静默降级、不注入空值冒充成功）。
        """
        eligible: list[ConnectorSpec] = []
        errors: list[dict[str, object]] = []
        for spec in specs:
            if self._is_stdio_credentialed(spec) and self._launcher is None:
                errors.append({
                    "capability_id": spec.capability_id,
                    "code": CONNECTOR_SECRET_INJECTION_UNSUPPORTED,
                    "message": "stdio 凭证注入需 spawn-env 间接层（未注内核地址），本期不注入",
                })
                continue
            missing = missing_key_refs(spec, self._secret_fetch)
            if missing:
                errors.append({
                    "capability_id": spec.capability_id, "code": CONNECTOR_AUTHORIZATION_MISSING,
                    "message": "连接器凭证未授权，拒绝装配：" + ",".join(
                        ref.rsplit(":", 1)[-1] for ref in missing),
                })
                continue
            eligible.append(spec)
        return eligible, errors

    def spawn_payload(self, capability_id: str) -> dict[str, object]:
        """spawn-env 取数（启动器已消费令牌）：真实命令＋凭证 env 内存副本。

        M5：必填缺失拒绝交换；可选键未配置即省略该 env（不注入空值冒充授权）。
        """
        spec = self._specs.get(capability_id)
        if spec is None or spec.mcp_type != "stdio" or not spec.command:
            raise SpawnEnvDenied("连接器不可用或非 stdio")
        required = required_key_refs(spec)
        env: dict[str, str] = {}
        for name, ref in spec.env_key_refs.items():
            if self._secret_fetch is None:
                if ref in required:
                    raise SpawnEnvDenied(
                        "连接器凭证未授权", code=CONNECTOR_AUTHORIZATION_MISSING)
                continue
            try:
                env[name] = self._secret_fetch(ref)
            except ConnectorSecretError as exc:
                if ref in required:
                    raise SpawnEnvDenied(exc.message, code=exc.code) from exc
                continue
        return {"command": spec.command, "args": list(spec.args), "env": env}

    # ── 声明跟踪与同步 ─────────────────────────────────────────────

    def _sync_defaults(self, workspace: LocalWorkspace) -> None:
        """把工作区继承面同步为当前 http 模板（已分叉会话另按声明集维护）。"""
        workspace.default_mcps = list(self.default_mcps)

    def _session_entry(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> tuple[DeclaredSessions, set[str] | None]:
        sessions = self._sessions.setdefault(workspace, {})
        key = (agent_id, session_id)
        if key not in sessions:
            sessions[key] = None
        return sessions, sessions[key]

    def _declared_contains(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> bool:
        sessions = self._sessions.get(workspace)
        if sessions is None:
            return False
        declared = sessions.get((agent_id, session_id))
        return isinstance(declared, set) and name in declared

    def _record_declared(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> None:
        sessions = self._sessions.setdefault(workspace, {})
        key = (agent_id, session_id)
        current = sessions.get(key)
        if not isinstance(current, set):
            current = {client.name for client in workspace.default_mcps}
            sessions[key] = current
        current.add(name)

    def _drop_declared(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> None:
        sessions = self._sessions.get(workspace)
        if sessions is None:
            return
        current = sessions.get((agent_id, session_id))
        if isinstance(current, set):
            current.discard(name)

    def _ready_spec(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> ConnectorSpec | None:
        ready = self._ready.get(workspace)
        if ready is None:
            return None
        return ready.get((agent_id, session_id), {}).get(name)

    def _record_ready(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str,
        name: str, spec: ConnectorSpec,
    ) -> None:
        ready = self._ready.setdefault(workspace, {})
        ready.setdefault((agent_id, session_id), {})[name] = spec

    def _drop_ready(
        self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> None:
        ready = self._ready.get(workspace)
        if ready is None:
            return
        entry = ready.get((agent_id, session_id))
        if entry is not None:
            entry.pop(name, None)

    def enabled_connectors(self) -> list[dict[str, str]]:
        """当前启用连接器清单（预热/降级投影展示面）。"""
        return [{"capability_id": cid, "name": self._specs[cid].display_name or cid}
                for cid in sorted(self._specs)]

    def enabled_stdio(self) -> list[dict[str, str]]:
        """启用且可装配的 stdio 连接器清单（会话预热目标）。"""
        return [{"capability_id": cid, "name": self._specs[cid].display_name or cid}
                for cid in sorted(self._specs) if self._is_stdio(self._specs[cid])]

    async def prepare_session(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        """会话声明同步（委托 sync.prepare_session）：不发起 stdio 连接。"""
        return await sync.prepare_session(self, workspace, agent_id, session_id)

    # ── 连接与注销 ────────────────────────────────────────────────

    def _error_message(self, exc: BaseException) -> str:
        if isinstance(exc, TimeoutError):
            return _timeout_message(self._op_timeout)
        return str(exc) or type(exc).__name__

    async def _close_quietly(self, client: MCPClient) -> None:
        try:
            await client.close()
        except Exception:  # 清理失败只记调试，不覆盖原始失败原因
            LOGGER.debug("关闭连接器副本失败：%s", client.name)

    async def _add_client(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> MCPClient:
        """构造副本→stdio 锁外 connect→add_mcp（锁内只登记）→运行时头（http）。

        connect 期间配置可能被 apply 更新：连接/登记后校验 revision 与规格，过期即
        回滚关闭，避免旧规格客户端在刷新后落位。
        """
        spec = self._specs.get(name)
        if spec is None:
            raise RuntimeError(f"连接器未启用：{name}")
        revision = self.spec_revision
        self._sync_defaults(workspace)
        client = _client_copy(self._build([spec])[0])
        added: MCPClient | None = None
        try:
            if client.is_stateful:
                await client.connect()
            self._ensure_current(name, spec, revision)
            added = await workspace.add_mcp(
                client, agent_id=agent_id or None, session_id=session_id or None)
            self._record_declared(workspace, agent_id, session_id, name)
            self._ensure_current(name, spec, revision)
            await self._set_headers(workspace, added, spec)
            self._record_ready(workspace, agent_id, session_id, name, spec)
            sync.clear_apply_errors(self, name, agent_id, session_id)
            return added
        except BaseException:
            if added is not None:
                # add_mcp 已登记声明：回滚，避免声明指向过期/被关闭的副本
                try:
                    await workspace.remove_mcp(
                        name, agent_id=agent_id or None, session_id=session_id or None)
                except Exception:
                    LOGGER.warning("连接器注入失败后回滚声明失败：%s", name)
                else:
                    self._drop_declared(workspace, agent_id, session_id, name)
                self._drop_ready(workspace, agent_id, session_id, name)
            await self._close_quietly(client)
            raise

    def _ensure_current(self, name: str, spec: ConnectorSpec, revision: int) -> None:
        if self.spec_revision != revision or self._specs.get(name) != spec:
            raise RuntimeError("连接器配置已变更，已放弃本次注入")

    async def warm_connector(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str,
            capability_id: str) -> None:
        """单连接器受控注入；超时/失败关闭副本并上抛（调用方记录原因）。"""
        spec = self._specs.get(capability_id)
        if spec is None:
            raise RuntimeError(f"连接器未启用：{capability_id}")
        if self._ready_spec(workspace, agent_id, session_id, capability_id) == spec:
            return
        if self._declared_contains(workspace, agent_id, session_id, capability_id):
            # 旧规格或上次注入失败遗留的声明：移除后按当前规格重建
            await self.remove_connector(workspace, agent_id, session_id, capability_id)
        try:
            await asyncio.wait_for(
                self._add_client(workspace, agent_id, session_id, capability_id),
                timeout=self._op_timeout)
        except TimeoutError:
            raise TimeoutError(_timeout_message(self._op_timeout)) from None
        except ValueError:  # 同名已在声明（并发在途）：同规格或并发登记均视为在位
            if (self._ready_spec(workspace, agent_id, session_id, capability_id) == spec
                    or self._declared_contains(workspace, agent_id, session_id, capability_id)):
                return
            raise

    async def remove_connector(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str, name: str
    ) -> None:
        await asyncio.wait_for(
            workspace.remove_mcp(
                name, agent_id=agent_id or None, session_id=session_id or None),
            timeout=self._op_timeout)
        self._drop_declared(workspace, agent_id, session_id, name)
        self._drop_ready(workspace, agent_id, session_id, name)

    async def _set_headers(
            self, workspace: LocalWorkspace, client: MCPClient, spec: ConnectorSpec) -> None:
        """http 凭证经官方 set_runtime_headers 注入活实例（不入持久化面）。

        B3：声明了 headers_key_refs 的客户端**无条件**刷新——全部键被撤销时以空 map
        清除旧运行时头；SSE 由初始 headers 注入、刷新走声明重建，此处跳过（官方拒 SSE）。
        """
        if spec.mcp_type != "http" or not spec.headers_key_refs or spec.transport == "sse":
            return
        await client.set_runtime_headers(runtime_headers(spec, self._secret_fetch))

    async def ensure_session(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        """会话预热便捷入口：同步声明并逐个连接启用 stdio，返回失败项。

        产品轮内由 ``ConnectorPreheat`` 逐连接器并行调度；此方法供启动器链与定向
        测试使用，语义与预热一致（失败逐项返回，不抛）。
        """
        errors = await self.prepare_session(workspace, agent_id, session_id)
        for item in self.enabled_stdio():
            cid = item["capability_id"]
            try:
                await self.warm_connector(workspace, agent_id, session_id, cid)
            except Exception as exc:
                message = self._error_message(exc)
                errors.append({"capability_id": cid, "message": message})
                LOGGER.warning("会话连接器预热失败（%s/%s:%s）：%s",
                               agent_id, session_id, cid, safe_error_name(exc))
        return errors

    # ── 配置同步与凭证刷新 ────────────────────────────────────────

    async def apply(
            self, specs: list[ConnectorSpec], *, refresh_existing: bool = False
    ) -> dict[str, object]:
        """按目标集合幂等同步（委托 sync.apply_config）。"""
        return await sync.apply_config(self, specs, refresh_existing=refresh_existing)
