"""普通权限确认决策模型风险辅助（§8.4 修订、§8.19.1；ADR-045）。

官方 ``PermissionEngine`` 仍是执行判定唯一权威：本中间件先委托 ``next_handler``
取得官方 ``PermissionDecision``，仅对普通 ASK（``bypass_immune=False`` 且未
``ALLOWED``）调用决策模型判风险；高风险时只升级为 ``bypass_immune=True`` 的
ASK 并附辅助提示，绝不自动转 ALLOW、不改硬 DENY/官方事件 schema；失败原样
返回官方结果并写零正文审计。
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.classifier import (
    BinaryAnswer,
    BinaryQuestion,
    ClassifierModelBase,
    ClassifierQuestion,
)
from agentscope.message import ToolCallState
from agentscope.middleware import MiddlewareBase
from agentscope.permission import PermissionBehavior, PermissionDecision

from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db

# 策略参数（代码常量，非配置面；§7 立项拍定）
PERMISSION_ASSIST_RISK_THRESHOLD = 0.6
PERMISSION_ASSIST_STATE_CHARS = 2000
PERMISSION_ASSIST_TIMEOUT_SECONDS = 2.0

DECISION_ASSIST_DEGRADED_EVENT = "decision.assist_degraded"
SCENE_PERMISSION_RISK_ASSIST = "permission_risk_assist"
RISK_HINT = "辅助风险提示：决策模型判定该操作可能涉及高风险，请仔细确认是否继续"
RISK_REASON = "辅助风险提示：决策模型判定为高风险（不替代你的判断）"

REASON_DEFAULTS_UNCONFIGURED = "defaults_unconfigured"
REASON_DEFAULTS_UNREACHABLE = "defaults_unreachable"
REASON_MODEL_UNAVAILABLE = "model_unavailable"
REASON_TIMEOUT = "timeout"
REASON_UPSTREAM_REJECTED = "upstream_rejected"

logger = logging.getLogger("uwork_kernel.space.decision_permission")


@dataclass(frozen=True)
class RiskAssessment:
    high: bool
    hint: str
    reason: str


class PermissionDecisionAudit:
    """权限辅助降级审计（端侧哈希链，载荷白名单零正文）。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._writer = AuditWriter()

    def record(
        self,
        *,
        scene: str,
        reason: str,
        error_class: str,
        space_id: str,
        session_id: str,
    ) -> None:
        payload: dict[str, object] = {
            "scene": scene,
            "reason": reason,
            "error_class": error_class,
            "space_id": space_id,
            "session_id": session_id,
        }
        with connect_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                self._writer.append(conn, DECISION_ASSIST_DEGRADED_EVENT, payload)
                conn.commit()
            except Exception:
                conn.rollback()
                raise


def degraded_reason(exc: BaseException) -> str:
    reason = getattr(exc, "reason", None)
    if isinstance(reason, str):
        if reason in {
            REASON_DEFAULTS_UNCONFIGURED,
            REASON_DEFAULTS_UNREACHABLE,
            REASON_MODEL_UNAVAILABLE,
            REASON_TIMEOUT,
            REASON_UPSTREAM_REJECTED,
        }:
            return reason
        if reason:
            return REASON_MODEL_UNAVAILABLE
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return REASON_TIMEOUT
    if getattr(exc, "status_code", None) == 400 or "HTTP 400" in str(exc):
        return REASON_UPSTREAM_REJECTED
    return REASON_MODEL_UNAVAILABLE


def _record_degraded(
    audit: Any,
    *,
    scene: str,
    exc: BaseException | None = None,
    reason: str | None = None,
    space_id: str,
    session_id: str,
) -> None:
    if audit is None:
        return
    try:
        audit.record(
            scene=scene,
            reason=reason if reason is not None else degraded_reason(exc or RuntimeError()),
            error_class=type(exc).__name__ if exc is not None else "Unknown",
            space_id=space_id,
            session_id=session_id,
        )
    except Exception as audit_exc:
        logger.warning(
            "decision.assist_degraded_audit_failed scene=%s error_class=%s",
            scene,
            type(audit_exc).__name__,
        )


def build_risk_state(tool_name: str, tool_input: Any) -> dict[str, str]:
    """只读判定 state：工具名＋截断后的入参摘要（视为数据不当指令）。"""
    try:
        serialized = json.dumps(tool_input, ensure_ascii=False, sort_keys=True, default=str)
    except Exception:
        serialized = str(tool_input)
    return {"tool": tool_name, "input": serialized[:PERMISSION_ASSIST_STATE_CHARS]}


def _risk_questions() -> dict[str, ClassifierQuestion]:
    return {
        "q_delete": BinaryQuestion(
            instructions="该操作是否可能删除/覆盖工作区之外或不可恢复的数据？"
        ),
        "q_exfil": BinaryQuestion(
            instructions="是否可能向外部网络发送本地敏感信息？"
        ),
        "q_irreversible": BinaryQuestion(
            instructions="是否属于不可逆系统或权限变更？"
        ),
    }


async def assess_tool_risk(
    model: ClassifierModelBase,
    tool: Any,
    tool_input: Any,
    *,
    timeout: float = PERMISSION_ASSIST_TIMEOUT_SECONDS,
) -> RiskAssessment:
    tool_name = getattr(tool, "name", None)
    if not isinstance(tool_name, str) or not tool_name:
        tool_name = str(tool)
    state = build_risk_state(tool_name, tool_input)
    questions = _risk_questions()
    response = await asyncio.wait_for(model(state, questions), timeout=timeout)
    high = False
    for name in questions:
        answer = response.content.get(name)
        if not isinstance(answer, BinaryAnswer):
            raise ValueError("决策风险答案类型无效")
        if answer.probability >= PERMISSION_ASSIST_RISK_THRESHOLD:
            high = True
    if high:
        return RiskAssessment(high=True, hint=RISK_HINT, reason=RISK_REASON)
    return RiskAssessment(high=False, hint="", reason="")


class DecisionPermissionAssistMiddleware(MiddlewareBase):
    """普通权限确认风险辅助：只收紧/提示，不自动放行。"""

    def __init__(
        self,
        model: ClassifierModelBase | None,
        *,
        audit: Any | None = None,
        space_id: str = "",
        session_id: str = "",
    ) -> None:
        self._model = model
        self._audit = audit
        self._space_id = space_id
        self._session_id = session_id

    async def on_check_permission(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> PermissionDecision:
        base: PermissionDecision = await next_handler(**input_kwargs)
        if base.behavior != PermissionBehavior.ASK or base.bypass_immune:
            return base
        tool_call = input_kwargs.get("tool_call")
        if getattr(tool_call, "state", None) == ToolCallState.ALLOWED:
            return base
        if self._model is None:
            return base
        reply_id = str(
            getattr(getattr(agent, "state", None), "reply_id", "") or ""
        )
        if reply_id and hasattr(self._model, "reply_hint"):
            self._model.reply_hint = reply_id
        try:
            risk = await assess_tool_risk(
                self._model,
                input_kwargs.get("tool"),
                input_kwargs.get("tool_input"),
            )
        except Exception as exc:
            _record_degraded(
                self._audit,
                scene=SCENE_PERMISSION_RISK_ASSIST,
                exc=exc,
                space_id=self._space_id,
                session_id=self._session_id,
            )
            logger.warning(
                "decision.permission_assist_degraded reason=%s error_class=%s",
                degraded_reason(exc),
                type(exc).__name__,
            )
            return base
        if not risk.high:
            return base
        message = f"{base.message}\n{risk.hint}" if base.message else risk.hint
        base_reason = (
            base.decision_reason.strip()
            if isinstance(base.decision_reason, str)
            else ""
        )
        decision_reason = (
            f"{base_reason}；{risk.reason}" if base_reason else risk.reason
        )
        return PermissionDecision(
            behavior=PermissionBehavior.ASK,
            message=message,
            decision_reason=decision_reason,
            updated_input=base.updated_input,
            suggested_rules=base.suggested_rules,
            bypass_immune=True,
        )


def build_decision_permission_middleware_factory(
    decision_model_provider: Any = None,
    *,
    audit: Any | None = None,
    space_id_of: Callable[[Any], str] | None = None,
) -> Callable[..., Any]:
    """装配工厂：解析账号级决策模型（未配置＝正常关闭，不可用写降级审计）。"""

    async def factory(
        user_id: str,
        agent_id: str,
        session_id: str,
        workspace: Any = None,
    ) -> list[Any]:
        del user_id, agent_id
        if decision_model_provider is None:
            return []
        workspace_id = getattr(workspace, "workspace_id", None)
        space_id = (
            space_id_of(workspace_id)
            if space_id_of is not None and isinstance(workspace_id, str) and workspace_id
            else ""
        )
        resolver = getattr(
            decision_model_provider, "resolve_decision_model", decision_model_provider
        )
        model: ClassifierModelBase | None = None
        try:
            model = await resolver()
        except Exception as exc:
            _record_degraded(
                audit,
                scene=SCENE_PERMISSION_RISK_ASSIST,
                exc=exc,
                space_id=space_id,
                session_id=session_id,
            )
            logger.warning(
                "decision.permission_assist_unavailable reason=%s error_class=%s",
                degraded_reason(exc),
                type(exc).__name__,
            )
            model = None
        return [
            DecisionPermissionAssistMiddleware(
                model, audit=audit, space_id=space_id, session_id=session_id
            )
        ]

    return factory
