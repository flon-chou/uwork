"""交互会话权限档切换（2026-12-01 聊天整改轮；software-design §8.4 末尾/§8.5 L4）。

UI 三档映射官方会话级 ``permission_mode``：每次询问=default、
自动审批=accept_edits、完全访问=bypass（``explore/dont_ask`` 不上 UI）。
行为语义全部由官方 ``PermissionEngine`` 求值序决定，产品不自研判定。

放行链路（唯一）：本服务 → ``OfficialClient.update_session_permission``
（携 ``permission_gate`` 进程内密钥头）→ 官方 ``PATCH /sessions/{id}``；
ASGI 过滤器对无密钥的官方直连 bypass 请求 403；官方 ``/schedule`` 面已由装配层
统一 404（§10.1），不经本链路。
会话须有 owner 绑定（``SPACE_SESSION_UNBOUND`` 409）；官方 409＝轮次运行中，
映射为 conflict（「轮次结束后可切换」）。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from uwork_kernel.transport.client import OfficialClientError

UI_PERMISSION_MODES = ("default", "accept_edits", "bypass")

# 发送载荷缺省档（§8.4：新会话缺省自动审批）
DEFAULT_SEND_PERMISSION_MODE = "accept_edits"

PERMISSION_MODE_INVALID = "CHAT_PERMISSION_MODE_INVALID"
PERMISSION_MODE_CONFLICT = "CHAT_PERMISSION_MODE_CONFLICT"
PERMISSION_MODE_FAILED = "CHAT_PERMISSION_MODE_FAILED"

CONFLICT_MESSAGE = "轮次运行中，暂不能切换权限模式，轮次结束后再试"


class PermissionModeApplyError(RuntimeError):
    """新会话权限落档失败（显式错误面；不得吞掉后按假定档位派发）。"""

    def __init__(self, code: str, status_code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.status_code = status_code


@dataclass(frozen=True)
class PermissionModeResult:
    """五态产品语义（model_switch 同族）：ok/invalid/not_found/unbound/conflict/failed。"""

    status: str
    status_code: int
    message: str
    mode: str | None = None


def validate_ui_mode(mode: str) -> bool:
    """UI 值域校验（pydantic 之外的显式单点，路由与 send 载荷共用）。"""
    return mode in UI_PERMISSION_MODES


async def apply_new_session_mode(
    official: Any, agent_id: str, session_id: str, mode: str | None
) -> None:
    """新会话落档（官方创建接口不收该字段，创建后补 PATCH）。

    落档成功后才允许继续派发；失败显式抛出既有权限档错误码，不以官方缺省档冒充
    用户选择（§8.4）。
    """
    resolved = mode if mode is not None else DEFAULT_SEND_PERMISSION_MODE
    if not validate_ui_mode(resolved):
        raise PermissionModeApplyError(
            PERMISSION_MODE_INVALID, 422,
            f"权限档无效：{resolved}（值域 {'/'.join(UI_PERMISSION_MODES)}）",
        )
    try:
        await official.update_session_permission(agent_id, session_id, resolved)
    except OfficialClientError as exc:
        code = PERMISSION_MODE_CONFLICT if exc.status_code == 409 else PERMISSION_MODE_FAILED
        raise PermissionModeApplyError(
            code, 409 if exc.status_code == 409 else 502,
            CONFLICT_MESSAGE if exc.status_code == 409 else f"权限档落档失败：{exc}",
        ) from exc
    except Exception as exc:
        raise PermissionModeApplyError(
            PERMISSION_MODE_FAILED, 502, f"权限档落档失败：{exc}"
        ) from exc


UNATTENDED_PERMISSION_MODE = "dont_ask"
# 内部档＝无人值守固定档＋界面三档（unattended=0 沿用账号当前默认权限档，§10.4）
_INTERNAL_SESSION_MODES = (UNATTENDED_PERMISSION_MODE, *UI_PERMISSION_MODES)


async def apply_internal_session_mode(
    official: Any, agent_id: str, session_id: str, mode: str
) -> None:
    """内核内部会话落档（含无人值守 dont_ask）：不经界面三档白名单与发送载荷。"""
    if mode not in _INTERNAL_SESSION_MODES:
        raise PermissionModeApplyError(
            PERMISSION_MODE_INVALID, 422,
            f"权限档无效：{mode}（值域 {'/'.join(_INTERNAL_SESSION_MODES)}）",
        )
    try:
        await official.update_session_permission(agent_id, session_id, mode)
    except OfficialClientError as exc:
        code = PERMISSION_MODE_CONFLICT if exc.status_code == 409 else PERMISSION_MODE_FAILED
        raise PermissionModeApplyError(
            code, 409 if exc.status_code == 409 else 502,
            CONFLICT_MESSAGE if exc.status_code == 409 else f"权限档落档失败：{exc}",
        ) from exc
    except Exception as exc:
        raise PermissionModeApplyError(
            PERMISSION_MODE_FAILED, 502, f"权限档落档失败：{exc}"
        ) from exc


async def apply_session_mode(
    official: Any,
    agent_id: str,
    session_id: str,
    mode: str | None,
    *,
    internal: str | None = None,
) -> None:
    """界面新会话走白名单落档；自动化等内部调用可显式指定内部档（含 dont_ask）。"""
    if internal is not None:
        await apply_internal_session_mode(official, agent_id, session_id, internal)
        return
    await apply_new_session_mode(official, agent_id, session_id, mode)


class PermissionModeService:
    """会话归属解析 → owner 绑定校验 → 官方 PATCH（密钥头）的薄编排。"""

    def __init__(self, *, official: Any, spaces: Any) -> None:
        self._official = official
        self._spaces = spaces

    async def set(self, session_id: str, mode: str) -> PermissionModeResult:
        if not validate_ui_mode(mode):
            return PermissionModeResult(
                "invalid", 422,
                f"权限档无效：{mode}（值域 {'/'.join(UI_PERMISSION_MODES)}）",
            )
        view = await self._official.locate_session(session_id)
        if view is None:
            return PermissionModeResult("not_found", 404, "会话不存在")
        agent_id = str(view.get("agent_id", ""))
        session = view.get("session", view)
        workspace_id = str(session.get("config", {}).get("workspace_id") or "")
        # 交互会话判据＝owner 绑定在案（§8.3 无归属不运行；绑定读取为只读探测）
        binding = None
        try:
            binding = (
                self._spaces.workspace_space_status(workspace_id) if workspace_id else None
            )
        except Exception:
            binding = None
        if binding is None:
            return PermissionModeResult(
                "unbound", 409,
                f"会话未建立空间关联：{session_id}（请先绑定空间再执行，§8.3）",
                mode=mode,
            )
        try:
            await self._official.update_session_permission(agent_id, session_id, mode)
        except OfficialClientError as exc:
            if exc.status_code == 409:
                return PermissionModeResult(
                    "conflict", 409, CONFLICT_MESSAGE, mode=mode
                )
            return PermissionModeResult(
                "failed", 502, f"权限档切换失败：{exc}", mode=mode
            )
        return PermissionModeResult("ok", 200, "", mode=mode)
