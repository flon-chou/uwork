"""连接器凭证内核半边（C2；§3.10/§3.18；钥匙串桥的内核端点与运行时注入）。

主进程是凭证唯一真源（Electron safeStorage，按 account+device+key_ref 隔离）；内核只在
**内存**持有推送副本（不落盘、不写日志），运行时经 ``secret_fetch`` 注入连接器：

- http 连接器经官方 ``set_runtime_headers`` 运行时注入（活实例状态，不入 ``.mcp`` 持久化）；
- stdio 连接器的环境变量在进程 spawn 时固定；官方 ``add_mcp`` 会把
  ``StdioMCPConfig.env`` 写入工作区 ``.mcp``——§1.4 数据根零明文红线下，stdio 凭证注入需
  登记的间接层，本期如实不注入（fail-closed，装配面逐项上报）；
- 缺授权拒绝装配并登记 ``CONNECTOR_AUTHORIZATION_MISSING``（§4.6 复用），不静默降级、
  不注入空值冒充成功；凭证变更后既有活实例刷新运行时请求头（下一轮生效）。

本地端点（§3.18 语义；"钥匙串桥"实现面，登记随本轮回写）：
``PUT /v1/connector-secrets``（主进程全量推送；只接受已声明 key_ref；零回显）与
``GET /v1/connector-secrets``（已安装连接器声明键＋授权状态；只含键名/用途/状态）。
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable, Iterable
from pathlib import Path

from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.mcp import MCPClient
from agentscope.workspace import LocalWorkspace
from fastapi import APIRouter
from pydantic import BaseModel

from uwork_kernel.connector_directory import (
    ConnectorDirectory,
    ConnectorError,
    ConnectorSpec,
    SecretFetch,
    build_clients,
    declared_mcp_sessions,
    existing_agent_ids,
    load_specs,
)
from uwork_kernel.errors import CodeMessageError

LOGGER = logging.getLogger("uwork_kernel.connector_secrets")
CONNECTOR_AUTHORIZATION_MISSING = "CONNECTOR_AUTHORIZATION_MISSING"  # §4.6 复用

DeclaredDirs = Callable[[], list[Path]]
OnChanged = Callable[[], Awaitable[dict[str, object]]]


class ConnectorSecretError(CodeMessageError):
    """连接器凭证域产品错误（code 为登记错误码）。"""


class ConnectorSecretStore:
    """内核内存凭证副本（主进程推送；不落盘、不写日志、零回显）。"""

    def __init__(self) -> None:
        self._secrets: dict[str, str] = {}

    def replace(self, mapping: dict[str, str]) -> int:
        """全量替换（主进程为唯一真源；空值视为撤销）。返回持有条目数。"""
        self._secrets = {
            str(key_ref): str(value)
            for key_ref, value in mapping.items()
            if str(key_ref) and str(value) != ""
        }
        return len(self._secrets)

    def has(self, key_ref: str) -> bool:
        return bool(self._secrets.get(key_ref))

    def fetch(self, key_ref: str) -> str:
        value = self._secrets.get(key_ref)
        if not value:
            raise ConnectorSecretError(
                CONNECTOR_AUTHORIZATION_MISSING,
                f"连接器凭证未授权（{key_ref}）：请在设置中心我的能力页完成授权")
        return value


def status_of(store: ConnectorSecretStore, key_ref: str) -> str:
    """键级授权状态（configured/missing；invalid 由主进程按密钥串可读性判据补齐）。"""
    return "configured" if store.has(key_ref) else "missing"


def declared_key_refs(specs: list[ConnectorSpec]) -> set[str]:
    refs: set[str] = set()
    for spec in specs:
        refs.update(spec.env_key_refs.values())
        refs.update(spec.headers_key_refs.values())
    return refs


def _declaration_rows(
        specs: list[ConnectorSpec], store: ConnectorSecretStore) -> list[dict[str, object]]:
    """声明键与状态（只含键名/用途/状态；永不回显值）。"""
    rows: list[dict[str, object]] = []
    for spec in specs:
        metas = {meta.key: meta for meta in spec.credential_keys}
        keys: list[dict[str, object]] = []
        for target, refs in (("env", spec.env_key_refs), ("header", spec.headers_key_refs)):
            for name, key_ref in refs.items():
                key = key_ref.rsplit(":", 1)[-1]
                meta = metas.get(key)
                keys.append({
                    "key": key,
                    "name": name,
                    "description": meta.description if meta else "",
                    "is_required": meta.is_required if meta else True,
                    "is_secret": meta.is_secret if meta else True,
                    "key_ref": key_ref,
                    "target": target,
                    "status": status_of(store, key_ref),
                })
        rows.append({
            "capability_id": spec.capability_id,
            "mcp_type": spec.mcp_type,
            # http 运行时注入；stdio 凭证注入需登记的间接层（本期不注入）
            "injectable": spec.mcp_type == "http" or not spec.credential_keys,
            "keys": keys,
        })
    return rows


class SecretsPayload(BaseModel):
    """主进程推送载荷（全量映射；只含 key_ref→值）。"""

    secrets: dict[str, str] = {}


def build_connector_secrets_router(
    store: ConnectorSecretStore,
    *,
    connector_dirs: DeclaredDirs,
    on_changed: OnChanged | None = None,
) -> APIRouter:
    """钥匙串桥内核端点（主进程推送/声明状态；票据面由壳层统一注入）。"""
    router = APIRouter()

    def _specs() -> list[ConnectorSpec]:
        specs: list[ConnectorSpec] = []
        for directory in connector_dirs():
            try:
                specs.append(ConnectorDirectory.load(directory))
            except ConnectorError:
                continue  # 坏清单由装配面逐项上报；声明面跳过
        return specs

    @router.put("/v1/connector-secrets")
    @router.post("/v1/connector-secrets")  # 同义：主进程票据通道以 body 存在判定 POST
    async def push_secrets(payload: SecretsPayload) -> dict[str, object]:
        declared = declared_key_refs(_specs())
        accepted = {ref: value for ref, value in payload.secrets.items() if ref in declared}
        stored = store.replace(accepted)
        assembly: dict[str, object] = {}
        if on_changed is not None:
            assembly = await on_changed()
        return {"status": "ok", "stored": stored, "assembly": assembly}

    @router.get("/v1/connector-secrets")
    def list_declarations() -> dict[str, object]:
        return {"connectors": _declaration_rows(_specs(), store)}

    return router


def connector_refresh(
    connectors: ConnectorRuntime | None, connector_dirs: DeclaredDirs) -> OnChanged:
    """凭证推送后的装配刷新回调：按交集重建并刷新既有 http 活实例运行时请求头。"""

    async def changed() -> dict[str, object]:
        if connectors is None:
            return {}
        try:
            return await connectors.apply(load_specs(connector_dirs()), refresh_existing=True)
        except ConnectorError as exc:
            return {"applied": [], "removed": [], "errors": [
                {"capability_id": "", "message": f"{exc.code}: {exc.message}"}]}

    return changed


def runtime_headers(spec: ConnectorSpec, secret_fetch: SecretFetch | None) -> dict[str, str]:
    """http 运行时请求头（name→凭证值；§3.10 钥匙串取数）。

    值只存活于活实例运行时状态（官方 ``set_runtime_headers`` 不入 ``model_dump``/
    ``.mcp`` 持久化），目录/日志零明文。
    """
    if secret_fetch is None or not spec.headers_key_refs:
        return {}
    return {name: secret_fetch(ref) for name, ref in spec.headers_key_refs.items()}


def missing_key_refs(spec: ConnectorSpec, secret_fetch: SecretFetch | None) -> list[str]:
    """未授权的 key_ref（用于装配前校验；空表＝全部可解析）。"""
    if secret_fetch is None:
        return [*spec.env_key_refs.values(), *spec.headers_key_refs.values()]
    missing: list[str] = []
    for ref in (*spec.env_key_refs.values(), *spec.headers_key_refs.values()):
        try:
            secret_fetch(ref)
        except Exception:  # 取数器缺条目（ConnectorSecretError）即未授权
            missing.append(ref)
    return missing


def _client_copy(client: MCPClient) -> MCPClient:
    """声明副本（与官方 default_mcps 同口径）：各工作区/会话持独立实例。"""
    return MCPClient.model_validate(client.model_dump(mode="json"))


class ConnectorRuntime:
    """运行时连接器注入面（§3.2.2/§3.18 D11；下一轮生效）。

    ``default_mcps`` 为活列表：构造期交给 ``LocalWorkspaceManager`` 后持续持有同一对象，
    管理器新建工作区取其当前内容（启动快照仅作新工作区播种面）；既有工作区经公开
    ``add_mcp``/``remove_mcp`` 增删——未分叉会话继承 default_mcps，``.mcp`` 已分叉
    (agent, session) 逐对维护。stdio 客户端 add_mcp 即 connect（官方语义），失败按
    能力收集上报，不静默。
    """

    def __init__(self, *, basedir: Path, user_id: str,
                 manager: LocalWorkspaceManager | None = None,
                 secret_fetch: SecretFetch | None = None,
                 default_mcps: list[MCPClient] | None = None) -> None:
        self.default_mcps: list[MCPClient] = default_mcps if default_mcps is not None else []
        self._basedir = basedir
        self._user_id = user_id
        self._manager = manager
        self._secret_fetch = secret_fetch
        self._specs: dict[str, ConnectorSpec] = {}
        # 每轮首见会话补齐集合（C2：新会话经 per-round 钩子获得凭证连接器）
        self._ensured_sessions: set[tuple[str, str]] = set()

    def bind_manager(self, manager: LocalWorkspaceManager) -> None:
        """装配入口在管理器建成后回绑（构造顺序：活列表先交给管理器）。"""
        self._manager = manager

    def bootstrap(self, capability_dirs: Iterable[Path]) -> None:
        """启动播种（同步）：按交集解析并填充 default_mcps 活列表；坏清单记警告不阻断。"""
        try:
            eligible, errors = self._eligible(load_specs(capability_dirs))
            for problem in errors:
                LOGGER.warning("连接器启动播种跳过：%s", problem["message"])
            self.default_mcps[:] = build_clients(eligible)
        except ConnectorError as exc:
            LOGGER.warning("连接器启动播种失败：%s: %s", exc.code, exc.message)

    def _eligible(
            self, specs: list[ConnectorSpec]) -> tuple[list[ConnectorSpec], list[dict[str, str]]]:
        """装配适用性判定（C2 凭证边界）：

        - stdio 声明了凭证：官方 add_mcp 会把 env 写入 .mcp（§1.4 数据根零明文红线），
          本期不注入（如实上报待登记的间接层）；
        - http 声明了凭证且未全部授权：拒绝装配并登记 CONNECTOR_AUTHORIZATION_MISSING
          （不静默降级、不注入空值冒充成功）。
        """
        eligible: list[ConnectorSpec] = []
        errors: list[dict[str, str]] = []
        for spec in specs:
            if spec.mcp_type == "stdio" and (spec.env_key_refs or spec.headers_key_refs):
                errors.append({
                    "capability_id": spec.capability_id,
                    "code": "CONNECTOR_SECRET_INJECTION_UNSUPPORTED",
                    "message": "stdio 凭证注入需登记的间接层（避免 .mcp 持久化明文），本期不注入",
                })
                continue
            missing = missing_key_refs(spec, self._secret_fetch)
            if missing:
                errors.append({
                    "capability_id": spec.capability_id,
                    "code": "CONNECTOR_AUTHORIZATION_MISSING",
                    "message": "连接器凭证未授权，拒绝装配：" + ",".join(
                        ref.rsplit(":", 1)[-1] for ref in missing),
                })
                continue
            eligible.append(spec)
        return eligible, errors

    async def _set_headers(
            self, workspace: LocalWorkspace, client: MCPClient, spec: ConnectorSpec) -> None:
        """http 凭证经官方 set_runtime_headers 注入活实例（不入 .mcp 持久化）。"""
        if spec.mcp_type != "http" or not spec.headers_key_refs:
            return
        headers = runtime_headers(spec, self._secret_fetch)
        if headers:
            await client.set_runtime_headers(headers)

    async def apply(
            self, specs: list[ConnectorSpec], *, refresh_existing: bool = False
    ) -> dict[str, object]:
        """按目标集合幂等同步：重建 default_mcps 活列表＋既有工作区增删。

        ``refresh_existing``＝凭证变更后的刷新：既有 http 活实例重建运行时请求头
        （set_runtime_headers）；stdio 无凭证（见 _eligible）。
        """
        eligible, errors = self._eligible(specs)
        self._specs = {spec.capability_id: spec for spec in eligible}
        self.default_mcps[:] = build_clients(eligible)
        templates = {client.name: client for client in self.default_mcps}
        applied: list[str] = []
        removed: list[str] = []
        if self._manager is None:
            return {"applied": applied, "removed": removed, "errors": errors}
        for agent_id in existing_agent_ids(self._basedir):
            workspace = await self._manager.get_workspace(self._user_id, agent_id, "")
            workspace.default_mcps = list(self.default_mcps)  # 未分叉会话继承面
            for (mcp_agent, session_id), names in declared_mcp_sessions(
                    Path(workspace.workdir)).items():
                for name in sorted(set(templates) - names):
                    try:
                        client = await workspace.add_mcp(
                            _client_copy(templates[name]),
                            agent_id=mcp_agent or None, session_id=session_id or None)
                        await self._set_headers(workspace, client, self._specs[name])
                        applied.append(f"{mcp_agent}/{session_id}:{name}")
                    except ValueError:  # 内存声明已含同名（持久化滞后）：视为已在位
                        applied.append(f"{mcp_agent}/{session_id}:{name}")
                    except Exception as exc:  # 连接失败等：逐项上报，不静默
                        errors.append({"capability_id": name, "message": str(exc)})
                for name in sorted(names - set(templates)):
                    await workspace.remove_mcp(
                        name, agent_id=mcp_agent or None, session_id=session_id or None)
                    removed.append(f"{mcp_agent}/{session_id}:{name}")
                if refresh_existing:
                    await self._refresh_live(workspace, mcp_agent, session_id)
        if refresh_existing:
            for (agent_id, session_id) in sorted(self._ensured_sessions):
                workspace = await self._manager.get_workspace(self._user_id, agent_id or "", "")
                await self._refresh_live(workspace, agent_id, session_id)
        return {"applied": applied, "removed": removed, "errors": errors}

    async def _refresh_live(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> None:
        """凭证变更刷新：既有 http 活实例 set_runtime_headers（官方运行时状态，不入持久化）。"""
        try:
            live = await workspace.list_mcps(
                agent_id=agent_id or None, session_id=session_id or None)
        except Exception as exc:  # 连接失败不阻断其余能力
            LOGGER.warning("连接器凭证刷新列举失败（%s/%s）：%s", agent_id, session_id, exc)
            return
        for client in live:
            spec = self._specs.get(client.name)
            if spec is None:
                continue
            try:
                await self._set_headers(workspace, client, spec)
            except Exception as exc:
                LOGGER.warning("连接器凭证注入失败（%s/%s:%s）：%s",
                                agent_id, session_id, client.name, exc)

    async def ensure_session(
            self, workspace: LocalWorkspace, agent_id: str, session_id: str) -> None:
        """每轮首见会话补齐（C2；§9.3 中间件每轮应用）：

        1) ``.mcp`` 已分叉会话补齐目标连接器（官方便捷面）；2) 对新旧会话统一把 http 凭证
        经 ``set_runtime_headers`` 注入活实例（模板不含静态凭证，未分叉会话亦需此步）。
        """
        key = (agent_id, session_id)
        if key in self._ensured_sessions:
            return
        self._ensured_sessions.add(key)
        declared = declared_mcp_sessions(Path(workspace.workdir))
        explicit = declared.get((agent_id, session_id))
        if explicit is not None:
            for name in sorted(set(self._specs) - explicit):
                spec = self._specs[name]
                try:
                    client = await workspace.add_mcp(
                        _client_copy(build_clients([spec])[0]),
                        agent_id=agent_id or None, session_id=session_id or None)
                    await self._set_headers(workspace, client, spec)
                except ValueError:
                    continue
                except Exception as exc:
                    LOGGER.warning("会话连接器补齐失败（%s/%s:%s）：%s",
                                    agent_id, session_id, name, exc)
        await self._refresh_live(workspace, agent_id, session_id)
