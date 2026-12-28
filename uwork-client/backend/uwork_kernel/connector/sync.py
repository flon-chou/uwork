"""连接器配置同步与会话声明维护（runtime 的协作模块）。

把「配置真源 → http 模板 / 已跟踪会话声明」的同步逻辑从 ``ConnectorRuntime``
拆出以控制单文件规模：apply 增删/刷新、会话准备与运行时头刷新共享同一套
会话声明跟踪；不直接持有连接实现（连接与注入仍由 runtime 提供）。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import TYPE_CHECKING

from agentscope.workspace import LocalWorkspace

from uwork_kernel.connector.directory import (
    ConnectorError,
    ConnectorSpec,
    load_specs,
)
from uwork_kernel.connector.secrets import runtime_headers
from uwork_kernel.platform.safe_log import safe_error_name

if TYPE_CHECKING:
    from uwork_kernel.connector.runtime import ConnectorRuntime

LOGGER = logging.getLogger(__name__)
DeclaredDirs = Callable[[], list[Path]]


def sse_headers(runtime: ConnectorRuntime, spec: ConnectorSpec) -> dict[str, str]:
    """SSE 凭证只能在连接建立时经初始 headers 注入（官方 set_runtime_headers 拒 SSE）。"""
    if spec.transport != "sse" or not spec.headers_key_refs:
        return {}
    return runtime_headers(spec, runtime._secret_fetch)


def _timeout_message(op_timeout: float) -> str:
    return f"连接器操作超时（{op_timeout:g}s），已放弃本次连接/注入"


def clear_apply_errors(
    runtime: ConnectorRuntime, capability_id: str, agent_id: str, session_id: str,
) -> None:
    """连接器会话注入恢复成功：移除该会话连接器的旧同步/刷新失败。

    避免刷新失败一次后，后续预热恢复成功仍被过期错误持续投影为降级。
    """
    runtime.last_apply_errors = [
        error for error in runtime.last_apply_errors
        if not (
            str(error.get("capability_id") or "") == capability_id
            and error.get("agent_id") == agent_id
            and error.get("session_id") == session_id
        )
    ]


async def prepare_session(
    runtime: ConnectorRuntime, workspace: LocalWorkspace,
    agent_id: str, session_id: str,
) -> list[dict[str, object]]:
    """会话声明同步：更新继承模板、移除失效声明、补齐已分叉会话的 http 模板。

    不发起 stdio 连接（由预热任务逐连接器执行）；返回逐项错误，不抛。
    """
    errors: list[dict[str, object]] = []
    runtime._sync_defaults(workspace)
    sessions, declared = runtime._session_entry(workspace, agent_id, session_id)
    if not isinstance(declared, set):
        return errors
    desired = set(runtime._specs)
    for name in sorted(declared - desired):
        try:
            await runtime.remove_connector(workspace, agent_id, session_id, name)
        except Exception as exc:  # 移除失败不阻断其余同步
            errors.append({"capability_id": name, "message": runtime._error_message(exc),
                           "agent_id": agent_id, "session_id": session_id})
    current = set(declared)
    for cid, spec in sorted(runtime._specs.items()):
        if runtime._is_stdio(spec):
            continue
        in_declared = cid in current
        if in_declared and runtime._ready_spec(workspace, agent_id, session_id, cid) == spec:
            continue
        try:
            if in_declared:
                await runtime.remove_connector(workspace, agent_id, session_id, cid)
            await asyncio.wait_for(
                runtime._add_client(workspace, agent_id, session_id, cid),
                timeout=runtime._op_timeout)
        except Exception as exc:
            errors.append({"capability_id": cid, "message": runtime._error_message(exc),
                           "agent_id": agent_id, "session_id": session_id})
    return errors


async def refresh_live(
    runtime: ConnectorRuntime, workspace: LocalWorkspace,
    agent_id: str, session_id: str,
    errors: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    """既有 http 活实例运行时头刷新（官方运行时状态，不入持久化）。"""
    failures: list[dict[str, object]] = []

    def record(capability_id: str, message: str) -> None:
        failures.append({"capability_id": capability_id, "message": message,
                         "refresh": True, "agent_id": agent_id, "session_id": session_id})
        LOGGER.warning("连接器凭证刷新失败（%s/%s:%s）：%s",
                       agent_id, session_id, capability_id, message)

    try:
        live = await asyncio.wait_for(
            workspace.list_mcps(agent_id=agent_id or None, session_id=session_id or None),
            timeout=runtime._op_timeout)
    except TimeoutError:
        record("", _timeout_message(runtime._op_timeout))
        live = []
    except Exception as exc:  # 列举失败不阻断其余能力
        record("", f"运行时实例列举失败：{safe_error_name(exc)}")
        live = []
    for client in live:
        spec = runtime._specs.get(client.name)
        if spec is None:
            continue
        try:
            await asyncio.wait_for(
                runtime._set_headers(workspace, client, spec),
                timeout=runtime._op_timeout)
        except TimeoutError:
            record(client.name, _timeout_message(runtime._op_timeout))
        except Exception as exc:
            record(client.name, f"凭证注入失败：{safe_error_name(exc)}")
    if errors is not None:
        errors.extend(failures)
    return failures


async def apply_config(
    runtime: ConnectorRuntime, specs: list[ConnectorSpec], *,
    refresh_existing: bool = False,
) -> dict[str, object]:
    """按目标集合幂等同步：重建 http 模板＋已跟踪会话声明增删/刷新。"""
    eligible, errors = runtime._eligible(specs)
    runtime.spec_revision += 1  # 先失效在途预热，再切换规格（_add_client 提交前校验）
    runtime._specs = {spec.capability_id: spec for spec in eligible}
    if refresh_existing and runtime._launcher is not None:
        runtime._launcher.registry.clear()  # 凭证轮换：旧 spawn 令牌一律失效
    templates = runtime._build(
        [spec for spec in eligible if not runtime._is_stdio(spec)])
    runtime.default_mcps[:] = templates
    applied: list[str] = []
    removed: list[str] = []
    for workspace, sessions in list(runtime._sessions.items()):
        runtime._sync_defaults(workspace)
        for (agent_id, session_id), declared in list(sessions.items()):
            current = set(declared) if isinstance(declared, set) else None
            if current is not None:
                desired = set(runtime._specs)
                for name in sorted(current - desired):
                    try:
                        await runtime.remove_connector(workspace, agent_id, session_id, name)
                        removed.append(f"{agent_id}/{session_id}:{name}")
                    except Exception as exc:
                        entry: dict[str, object] = {
                            "capability_id": name,
                            "message": runtime._error_message(exc),
                            "agent_id": agent_id, "session_id": session_id,
                        }
                        if refresh_existing:
                            entry["refresh"] = True
                        errors.append(entry)
                tracked = sessions.get((agent_id, session_id))
                present = set(tracked) if isinstance(tracked, set) else set()
                for cid, spec in sorted(runtime._specs.items()):
                    if runtime._is_stdio(spec) or cid in present:
                        continue
                    try:
                        await asyncio.wait_for(
                            runtime._add_client(workspace, agent_id, session_id, cid),
                            timeout=runtime._op_timeout)
                        applied.append(f"{agent_id}/{session_id}:{cid}")
                    except Exception as exc:
                        entry = {
                            "capability_id": cid,
                            "message": runtime._error_message(exc),
                            "agent_id": agent_id, "session_id": session_id,
                        }
                        if refresh_existing:
                            entry["refresh"] = True
                        errors.append(entry)
            if refresh_existing:
                tracked = sessions.get((agent_id, session_id))
                rebuild = sorted(tracked) if isinstance(tracked, set) else []
                for cid in rebuild:
                    refresh_spec = runtime._specs.get(cid)
                    if refresh_spec is None or not (
                        runtime._is_stdio(refresh_spec) or refresh_spec.transport == "sse"
                    ):
                        continue
                    try:
                        await runtime.remove_connector(workspace, agent_id, session_id, cid)
                        await runtime.warm_connector(workspace, agent_id, session_id, cid)
                        applied.append(f"{agent_id}/{session_id}:{cid}")
                    except Exception as exc:
                        message = runtime._error_message(exc)
                        errors.append({
                            "capability_id": cid, "message": message,
                            "agent_id": agent_id, "session_id": session_id,
                            "refresh": True,
                        })
                        LOGGER.warning("连接器凭证刷新失败（%s/%s:%s）：%s",
                                       agent_id, session_id, cid, safe_error_name(exc))
                await refresh_live(runtime, workspace, agent_id, session_id, errors)
    runtime.last_apply_errors = list(errors)
    return {"applied": applied, "removed": removed, "errors": errors}


def connector_refresh(
        connectors: ConnectorRuntime | None, connector_dirs: DeclaredDirs,
        lock: asyncio.Lock | None = None) -> Callable[[], Awaitable[dict[str, object]]]:
    """凭证推送后的装配刷新回调：重建（stdio 换新 env）并刷新 http 运行时请求头。"""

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
