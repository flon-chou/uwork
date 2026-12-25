"""连接器运行时注入面（§3.2.2/§3.18 D11/C2；下一轮生效）。

``default_mcps`` 为活列表（管理器新建工作区取其当前内容）；既有工作区经官方公开
``add_mcp``/``remove_mcp`` 增删。凭证注入边界：

- http：模板不含静态凭证；活实例经官方 ``set_runtime_headers`` 注入（不入 ``.mcp``）；
- stdio 声明凭证：不进入模板（模板令牌会被多会话复用），由每轮首见会话按会话播种
  启动器客户端（一次性 spawn 令牌，见 connector_launcher）；凭证更新经
  ``remove_mcp``/``add_mcp`` 重建进程取新 env（§8.5）；
- 缺授权拒装配报 ``CONNECTOR_AUTHORIZATION_MISSING``；无间接层（launcher 缺省，
  如未注内核地址的装配面）保持 ``CONNECTOR_SECRET_INJECTION_UNSUPPORTED`` fail-closed。
失败逐项上报，不静默。每 workspace 实例首见会话集合为弱引用：管理器淘汰重建工作区后
自动重新播种（新实例新令牌），不依赖进程级去重。
"""

from __future__ import annotations

import asyncio
import logging
import weakref
from collections.abc import Awaitable, Callable, Iterable
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import MCPClient
from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.directory import (
    ConnectorError,
    ConnectorSpec,
    SecretFetch,
    build_clients,
    declared_mcp_sessions,
    existing_agent_ids,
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


def workspace_state_root(workspace: LocalWorkspace) -> Path:
    """内部状态根：执行根工作区的 skills/sessions/.mcp 落账号内部（§8.3 解耦）。"""
    state_root = getattr(workspace, "state_root", None)
    return Path(state_root if state_root is not None else workspace.workdir)

LOGGER = logging.getLogger("uwork_kernel.connector.runtime")
CONNECTOR_SECRET_INJECTION_UNSUPPORTED = "CONNECTOR_SECRET_INJECTION_UNSUPPORTED"
CONNECTOR_OPERATION_TIMEOUT = 30.0  # 单连接器连接/注入上限；超时只放弃该连接器，不阻塞开轮
DeclaredDirs = Callable[[], list[Path]]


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

    stdio 客户端 add_mcp 即 connect（官方语义），失败按能力收集上报，不静默。
    m5：单能力连接/注入以 ``op_timeout`` 限时——慢 MCP 只影响自身，账号级变更锁在
    有界时间内释放，不阻塞安装/启停/卸载等其它变更。
    """

    def __init__(self, *, basedir: Path, user_id: str,
                 manager: LocalWorkspaceManager | None = None,
                 secret_fetch: SecretFetch | None = None,
                 default_mcps: list[MCPClient] | None = None,
                 launcher: LauncherFactory | None = None,
                 op_timeout: float = CONNECTOR_OPERATION_TIMEOUT) -> None:
        self.default_mcps: list[MCPClient] = default_mcps if default_mcps is not None else []
        self._basedir = basedir
        self._user_id = user_id
        self._manager = manager
        self._secret_fetch = secret_fetch
        self._launcher = launcher
        self._op_timeout = op_timeout
        self._specs: dict[str, ConnectorSpec] = {}
        # 每 workspace 实例首见会话补齐集合（弱引用：工作区淘汰重建后重新播种）
        self._ensured: weakref.WeakKeyDictionary[
            LocalWorkspace, set[tuple[str, str]]] = weakref.WeakKeyDictionary()
        self.last_apply_errors: list[dict[str, object]] = []
        self.spec_revision = 0

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        """装配入口在管理器建成后回绑（构造顺序：活列表先交给管理器）。"""
        self._manager = manager

    @staticmethod
    def _is_stdio_credentialed(spec: ConnectorSpec) -> bool:
        return spec.mcp_type == "stdio" and bool(spec.env_key_refs or spec.headers_key_refs)

    def _build(self, specs: list[ConnectorSpec]) -> list[MCPClient]:
        override = self._launcher.override if self._launcher is not None else None
        return build_clients(specs, stdio_override=override)

    def bootstrap(self, capability_dirs: Iterable[Path]) -> None:
        """启动播种（同步）：按交集解析并填充 default_mcps 活列表；坏清单记警告不阻断。"""
        try:
            eligible, errors = self._eligible(load_specs(capability_dirs))
            for problem in errors:
                LOGGER.warning("连接器启动播种跳过：%s", problem["message"])
            self.last_apply_errors = list(errors)
            self._specs = {spec.capability_id: spec for spec in eligible}
            self.default_mcps[:] = self._build(
                [spec for spec in eligible if not self._is_stdio_credentialed(spec)])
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

    async def _add(self, workspace: LocalWorkspace, agent_id: str, session_id: str,
                   name: str, applied: list[str], errors: list[dict[str, object]], *,
                   refresh: bool = False) -> None:
        """逐会话注入一个客户端；``refresh``＝凭证刷新上下文（stdio 重建）。

        M2：刷新上下文中的超时/连接失败与活实例刷新失败同锚——统一带 ``refresh`` 标记，
        推送端点据此回 502 让主进程保留待补推重试；与期望的缺授权拒装配区分。
        """

        def failure(message: str) -> dict[str, object]:
            entry: dict[str, object] = {"capability_id": name, "message": message,
                                        "agent_id": agent_id, "session_id": session_id}
            if refresh:
                entry["refresh"] = True
            return entry

        try:
            await asyncio.wait_for(
                self._add_client(workspace, agent_id, session_id, name),
                timeout=self._op_timeout)
            applied.append(f"{agent_id}/{session_id}:{name}")
            self._ensured.setdefault(workspace, set()).add((agent_id, session_id))
        except ValueError:  # 内存声明已含同名（持久化滞后）：视为已在位
            applied.append(f"{agent_id}/{session_id}:{name}")
        except TimeoutError:  # m5：慢 MCP 限时放弃，逐项上报不占锁
            errors.append(failure(_timeout_message(self._op_timeout)))
        except Exception as exc:  # 连接失败等：逐项上报，不静默
            errors.append(failure(str(exc)))

    async def _add_client(self, workspace: LocalWorkspace, agent_id: str,
                          session_id: str, name: str) -> MCPClient:
        """连接与运行时头注入（受 ``_add`` 的单能力超时约束）。"""
        client = await workspace.add_mcp(
            _client_copy(self._build([self._specs[name]])[0]),
            agent_id=agent_id or None, session_id=session_id or None)
        await self._set_headers(workspace, client, self._specs[name])
        return client

    async def _set_headers(
            self, workspace: LocalWorkspace, client: MCPClient, spec: ConnectorSpec) -> None:
        """http 凭证经官方 set_runtime_headers 注入活实例（不入 .mcp 持久化）。

        B3：声明了 headers_key_refs 的客户端**无条件**刷新——全部键被撤销时以空 map
        清除旧运行时头，避免撤销后仍携带已失效凭证。
        """
        if spec.mcp_type != "http" or not spec.headers_key_refs:
            return
        await client.set_runtime_headers(runtime_headers(spec, self._secret_fetch))

    async def apply(
            self, specs: list[ConnectorSpec], *, refresh_existing: bool = False
    ) -> dict[str, object]:
        """按目标集合幂等同步：重建模板＋既有工作区增删。

        ``refresh_existing``＝凭证变更后的刷新：作废旧 spawn 令牌，http 再注入运行时
        请求头；stdio 声明凭证的既有客户端经 remove_mcp/add_mcp 重建进程取新 env。
        """
        eligible, errors = self._eligible(specs)
        self._specs = {spec.capability_id: spec for spec in eligible}
        if refresh_existing and self._launcher is not None:
            self._launcher.registry.clear()  # 凭证轮换：旧 spawn 令牌一律失效
        templates = {client.name: client for client in self._build(
            [spec for spec in eligible if not self._is_stdio_credentialed(spec)])}
        self.default_mcps[:] = list(templates.values())
        applied: list[str] = []
        removed: list[str] = []
        if self._manager is None:
            self.last_apply_errors = list(errors)
            self.spec_revision += 1
            self._ensured.clear()
            return {"applied": applied, "removed": removed, "errors": errors}
        seeded = {name for name, spec in self._specs.items()
                  if self._is_stdio_credentialed(spec)}
        for agent_id in existing_agent_ids(self._basedir):
            workspace = await self._manager.get_workspace(self._user_id, agent_id, "")
            workspace.default_mcps = list(self.default_mcps)  # 未分叉会话继承面
            for (mcp_agent, session_id), names in declared_mcp_sessions(
                    workspace_state_root(workspace)).items():
                for name in sorted(set(templates) - names):
                    await self._add(workspace, mcp_agent, session_id, name, applied, errors)
                for name in sorted(seeded - names):
                    await self._add(workspace, mcp_agent, session_id, name, applied, errors)
                for name in sorted(names - set(templates) - seeded):
                    await workspace.remove_mcp(
                        name, agent_id=mcp_agent or None, session_id=session_id or None)
                    removed.append(f"{mcp_agent}/{session_id}:{name}")
                if refresh_existing:
                    for name in sorted(names & seeded):
                        await workspace.remove_mcp(
                            name, agent_id=mcp_agent or None, session_id=session_id or None)
                        # M2：凭证刷新上下文的 stdio 重建失败须带 refresh 标记（推送端点回 502）
                        await self._add(
                            workspace, mcp_agent, session_id, name, applied, errors,
                            refresh=True)
                    await self._refresh_live(workspace, mcp_agent, session_id, errors)
        if refresh_existing:
            for workspace, sessions in list(self._ensured.items()):
                for (agent_id, session_id) in sorted(sessions):
                    await self._refresh_live(workspace, agent_id, session_id, errors)
        self.last_apply_errors = list(errors)
        self.spec_revision += 1
        self._ensured.clear()  # 启用集合/凭证变更后，下次会话激活重新核对注入
        return {"applied": applied, "removed": removed, "errors": errors}

    async def _refresh_live(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str,
            errors: list[dict[str, object]] | None = None) -> list[dict[str, object]]:
        """既有 http 活实例运行时头刷新（官方运行时状态，不入持久化）。

        M3：列举/注入失败**不再只记日志**——带 ``refresh`` 标记进装配结果（errors 给出时
        同时收集），推送端点据此回失败，主进程保留待补推标记重试。m5：单实例操作限时。
        """
        failures: list[dict[str, object]] = []

        def record(capability_id: str, message: str) -> None:
            failures.append({"capability_id": capability_id, "message": message,
                             "refresh": True, "agent_id": agent_id, "session_id": session_id})
            LOGGER.warning("连接器凭证刷新失败（%s/%s:%s）：%s",
                           agent_id, session_id, capability_id, message)

        try:
            live = await asyncio.wait_for(
                workspace.list_mcps(agent_id=agent_id or None, session_id=session_id or None),
                timeout=self._op_timeout)
        except TimeoutError:
            record("", _timeout_message(self._op_timeout))
            live = []
        except Exception as exc:  # 列举失败不阻断其余能力
            record("", f"运行时实例列举失败：{exc}")
            live = []
        for client in live:
            spec = self._specs.get(client.name)
            if spec is None:
                continue
            try:
                await asyncio.wait_for(
                    self._set_headers(workspace, client, spec), timeout=self._op_timeout)
            except TimeoutError:
                record(client.name, _timeout_message(self._op_timeout))
            except Exception as exc:
                record(client.name, f"凭证注入失败：{exc}")
        if errors is not None:
            errors.extend(failures)
        return failures

    def enabled_connectors(self) -> list[dict[str, str]]:
        """当前启用连接器清单（预热未完成时的降级提示面）。"""
        return [{"capability_id": cid, "name": self._specs[cid].display_name or cid}
                for cid in sorted(self._specs)]

    async def ensure_session(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str
    ) -> list[dict[str, object]]:
        """会话生命周期预热：只做首次补齐，不做每轮凭证刷新（§8.17.8）。

        失败逐项返回 ``{capability_id,message}``；调用方置连接器状态 degraded，
        轮次内只读状态并跳过未就绪项。
        """
        key = (agent_id, session_id)
        seen = self._ensured.setdefault(workspace, set())
        declared = declared_mcp_sessions(workspace_state_root(workspace))
        explicit = declared.get(key)
        failures: list[dict[str, object]] = []
        if key not in seen:
            for name, spec in sorted(self._specs.items()):
                if self._is_stdio_credentialed(spec):
                    if explicit is not None and name in explicit:
                        await asyncio.wait_for(
                            workspace.remove_mcp(
                                name, agent_id=agent_id or None, session_id=session_id or None),
                            timeout=self._op_timeout)
                elif explicit is None or name in explicit:
                    continue
                try:
                    await asyncio.wait_for(
                        self._add_client(workspace, agent_id, session_id, name),
                        timeout=self._op_timeout)
                except ValueError:  # 已在位（持久化滞后）：视为补齐
                    continue
                except TimeoutError:
                    failures.append({
                        "capability_id": name,
                        "message": _timeout_message(self._op_timeout),
                    })
                except Exception as exc:
                    failures.append({"capability_id": name, "message": str(exc)})
                    LOGGER.warning("会话连接器预热失败（%s/%s:%s）：%s",
                                   agent_id, session_id, name, exc)
            if not failures:
                seen.add(key)
        return failures


def connector_refresh(
        connectors: ConnectorRuntime | None, connector_dirs: DeclaredDirs,
        lock: asyncio.Lock | None = None) -> Callable[[], Awaitable[dict[str, object]]]:
    """凭证推送后的装配刷新回调：重建（stdio 换新 env）并刷新 http 运行时请求头。

    M2：与安装/启停/卸载共享账号级变更锁（app 注入同一把）——凭证刷新与停用/卸载
    串行，避免刷新读到变更中的启用集合。
    m5：锁内保留串行语义，但单能力连接/注入由 ``ConnectorRuntime`` 的 ``op_timeout``
    限时——慢 MCP 只影响自身，锁在有界时间内释放，不阻塞其它变更。
    """

    async def changed() -> dict[str, object]:
        if connectors is None:
            return {}
        try:
            if lock is None:
                return await connectors.apply(load_specs(connector_dirs()), refresh_existing=True)
            async with lock:
                return await connectors.apply(
                    load_specs(connector_dirs()), refresh_existing=True)
        except ConnectorError as exc:
            return {"applied": [], "removed": [], "errors": [
                {"capability_id": "", "message": f"{exc.code}: {exc.message}"}]}

    return changed