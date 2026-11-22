"""偏好中间件与窗口钳位（T-c02；US-CLI-25/27；§9.3/§9.4/§3.11.1）。

- ``PreferenceMiddleware.on_reply``：本轮偏好经 ``merge_parameters`` 写回
  ``agent.model.parameters``（类型保持官方参数类），窗口按 §9.4 公式换算并
  钳位到 ``agent.context_config``（``compression_fallback_to_truncation=False``
  ——压缩失败宁可报错不静默截断）；在 ``next_handler()`` 之前改写即生效
  （官方每轮重建 Agent，§9.3 依据）。
- ``clamp_window``：trigger=clamp(window/size, 0.30, 0.90)、
  reserve=min(0.10, trigger/2)、buffer=min(0.20, trigger-0.05)；未钳位的
  低窗口会触发官方构造校验抛错（buffer ≥ trigger 即失败），钳位后必过。
- ``PreferenceStore``：``system_preference_cache`` 读写（§3.11.1 全契约：
  ``payload_json`` 双域独立版本＋``pending_write_json`` 离线暂存＋重放仅清
  被确认 local_write_id）＋60s 内存缓存（§9.3 中间件取偏好通道）。
- §9.9 平台五档→厂商字段默认映射是数据（``LEVEL_PARAM_DEFAULT``），
  T-c03 能力注册表以云端 ``level_map`` 覆盖（``level_map`` 参数注入）。
"""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import math
import secrets
import sqlite3
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.agent import ContextConfig
from agentscope.event import CustomEvent
from agentscope.middleware import MiddlewareBase
from pydantic import BaseModel

# 错误码登记（§9.4 三条硬规则「不可行则拒绝」；界面提示「请新建会话或调大窗口」）
CONTEXT_COMPRESSION_FAILED = "CONTEXT_COMPRESSION_FAILED"

# §9.4 钳位公式常数
TRIGGER_MIN = 0.30
TRIGGER_MAX = 0.90
WINDOW_FLOOR_TOKENS = 8192  # 界面滑杆下限 = ceil(max(0.30×size, 8192))

# 偏好内存缓存时长（§9.3：中间件工厂按账号取偏好，60s 缓存）
PREFERENCE_TTL_SECONDS = 60.0

_MODEL_DOMAIN = "model"
_CAPABILITY_DOMAIN = "capability"


class _Clear:
    """清除该参数字段（如 Anthropic 关思考必须清 ``thinking_mode``，§9.1）。"""

    def __repr__(self) -> str:  # pragma: no cover - 调试展示
        return "<CLEAR>"


CLEAR = _Clear()


# ---------------------------------------------------------------------------
# 窗口换算与钳位（§9.4）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class WindowClamp:
    """钳位后的 ContextConfig 三比值（构造不变式由公式保证）。"""

    trigger_ratio: float
    reserve_ratio: float
    context_buffer_ratio: float


def clamp_window(window_tokens: int, context_size: int) -> WindowClamp:
    """按 §9.4 公式钳位；官方校验要求 reserve < trigger 且 buffer < trigger。"""
    if context_size <= 0:
        raise ValueError("模型上下文上限必须为正（ModelCard.context_size）")
    if window_tokens < 0:
        raise ValueError("有效窗口不能为负")
    trigger = min(TRIGGER_MAX, max(TRIGGER_MIN, window_tokens / context_size))
    return WindowClamp(
        trigger_ratio=trigger,
        reserve_ratio=min(0.10, trigger / 2),
        context_buffer_ratio=min(0.20, trigger - 0.05),
    )


def window_bounds(context_size: int) -> tuple[int, int]:
    """界面滑杆区间 ``[max(0.30×size, 8192), 0.90×size]``（§9.2/§9.4）。"""
    return math.ceil(max(TRIGGER_MIN * context_size, WINDOW_FLOOR_TOKENS)), int(
        TRIGGER_MAX * context_size
    )


def clamp_window_preference(
    window_tokens: int, context_size: int
) -> tuple[int, str | None]:
    """保存端钳位（§9.4 双钳位之一）：低于下限抬到下限并返回提示。

    示例（US-CLI-27）：1M 模型设 200K → 非法（trigger=0.20 低于 0.30）→
    抬到 300K 并提示；设 300K → 边界合法原值通过。
    """
    lower, upper = window_bounds(context_size)
    if window_tokens < lower:
        return lower, (
            f"窗口低于下限：系统至少保留 10% 输出 + 20% 压缩缓冲，已抬到 {lower} tokens"
        )
    if window_tokens > upper:
        return upper, f"窗口高于上限：保留 10% 给输出，已降到 {upper} tokens"
    return window_tokens, None


# ---------------------------------------------------------------------------
# 五档 → 官方参数字段（§9.9 默认映射，数据非分支）
# ---------------------------------------------------------------------------

LEVELS = ("off", "low", "medium", "high", "max")

LEVEL_PARAM_DEFAULT: dict[str, dict[str, Any]] = {
    "off": {
        "reasoning_effort": "none",
        "thinking_enable": False,
        "thinking_mode": CLEAR,  # Anthropic：mode 优先于开关，必须清空
    },
    "low": {
        "reasoning_effort": "low",
        "thinking_enable": True,
        "thinking_budget": 4096,
        "thinking_mode": "adaptive",
    },
    "medium": {
        "reasoning_effort": "medium",
        "thinking_enable": True,
        "thinking_budget": 8192,
        "thinking_mode": "adaptive",
    },
    "high": {
        "reasoning_effort": "high",
        "thinking_enable": True,
        "thinking_budget": 16384,
        "thinking_mode": "adaptive",
    },
    "max": {
        "reasoning_effort": "xhigh",
        "thinking_enable": True,
        "thinking_budget": 32768,
        "thinking_mode": "adaptive",
    },
}


@dataclass(frozen=True)
class RoundPreference:
    """一轮生效的偏好（保存端已钳位后的目标值）。"""

    thinking: bool | None = None
    level: str | None = None
    display: bool | None = None
    window_tokens: int | None = None


def translate_preference(
    pref: RoundPreference,
    level_map: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """把四控件偏好翻译成官方参数字段更新集（§9.9；level_map 覆盖默认表）。

    仅产出候选字段；不在目标参数类上的字段由 ``merge_parameters`` 丢弃。
    """
    updates: dict[str, Any] = {}
    table = level_map or LEVEL_PARAM_DEFAULT
    if pref.level is not None:
        if pref.level not in table:
            raise ValueError(f"未知思考档位：{pref.level}（合法档位 {LEVELS}）")
        updates.update(table[pref.level])
    elif pref.thinking is not None:
        # 只拨开关不动档位：沿用该开关语义（开＝adaptive 档字段不强制、关＝off 行）
        updates.update(table["off"] if not pref.thinking else {})
        if pref.thinking:
            updates["thinking_enable"] = True
    if pref.display is not None:
        # §9.6：Anthropic 新模型开显示必须显式设摘要档，关显示=省略
        updates["thinking_display"] = "summarized" if pref.display else "omitted"
    return updates


def merge_parameters(parameters: BaseModel, updates: dict[str, Any]) -> BaseModel:
    """merge(当前参数, 本轮偏好)——类型保持官方参数类（§9.3）。

    参数类没有的字段丢弃（能力差异由卡隐藏控件，不靠请求携带，§9.5）；
    ``CLEAR`` 表示从当前值中移除该字段（回到未配置＝不下发，2.0.12 语义）。
    """
    fields = type(parameters).model_fields
    data: dict[str, Any] = parameters.model_dump()
    for key, value in updates.items():
        if key not in fields:
            continue
        if isinstance(value, _Clear):
            data.pop(key, None)
        else:
            data[key] = value
    return type(parameters).model_validate(data)


# ---------------------------------------------------------------------------
# 本地缓存契约（§3.11.1）
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PendingWrite:
    """一条离线暂存写（按域独立，重放仅清被确认 local_write_id）。"""

    domain: str
    value: dict[str, Any]
    local_write_id: str
    written_at: str


class PreferenceStore:
    """``system_preference_cache`` 读写＋60s 内存缓存（单账号运行时）。

    - ``refresh_from_cloud``：云端 GET/PUT 成功后事务外刷新对应域缓存
      （多端后写胜出：以云端回包为准整域覆盖）。
    - ``stage_offline_write``：断网写暂存（完整目标值＋local_write_id），
      置 ``has_unsynced_write=1``，不静默丢失。
    - ``replay_pending``：重连重放当前待写目标；成功仅清除被确认的
      local_write_id（重放期间的新编辑不丢），失败保留并报告未同步。
    """

    def __init__(
        self,
        db_path: Path,
        account_id: str,
        clock: Callable[[], float] = time.monotonic,
        ttl_seconds: float = PREFERENCE_TTL_SECONDS,
    ) -> None:
        self._db_path = db_path
        self._account_id = account_id
        self._clock = clock
        self._ttl = ttl_seconds
        self._memo: dict[str, tuple[float, dict[str, Any]]] = {}

    # —— 读取（60s 内存缓存 → SQLite）——

    def model_domain(self) -> dict[str, Any]:
        """模型偏好域 ``{pref_version, value}``（无行→空对象＋版本 0）。"""
        return self._domain(_MODEL_DOMAIN)

    def capability_domain(self) -> dict[str, Any]:
        return self._domain(_CAPABILITY_DOMAIN)

    def current_preference(self, model_name: str) -> RoundPreference | None:
        """逐模型覆盖优先，其次默认档（§9.7 自定义页签语义的服务端镜像）。"""
        domain = self.model_domain()
        value = domain.get("value") or {}
        entry = (value.get("overrides") or {}).get(model_name) or (
            value.get("defaults") or {}
        )
        if not entry:
            return None
        return RoundPreference(
            thinking=entry.get("thinking"),
            level=entry.get("level"),
            display=entry.get("display"),
            window_tokens=entry.get("window_tokens"),
        )

    def _domain(self, domain: str) -> dict[str, Any]:
        now = self._clock()
        memo = self._memo.get(domain)
        if memo is not None and now - memo[0] < self._ttl:
            return memo[1]
        payload = self._read_payload()
        result = payload.get(domain) or {"pref_version": 0}
        self._memo[domain] = (now, result)
        return result

    # —— 云端同步 ——

    def refresh_from_cloud(
        self,
        domain: str,
        pref_version: int,
        value: dict[str, Any] | list[str],
    ) -> None:
        """云端保存成功/拉取成功后刷新对应域缓存（§3.11.1 事务外刷新）。"""
        self._mutate(
            lambda payload: payload.__setitem__(
                domain, {"pref_version": pref_version, "value": value}
            )
        )
        self._memo.pop(domain, None)

    async def replay_pending(
        self,
        put: Callable[[str, dict[str, Any] | list[str]], Awaitable[dict[str, Any]]],
    ) -> dict[str, str]:
        """重连重放：逐域调用云端 PUT；成功仅清被确认 local_write_id。

        ``put`` 返回云端回包（含 pref_version）；重放期间产生的新编辑
        （local_write_id 不同）不被清除。
        """
        report: dict[str, str] = {}
        pending: dict[str, dict[str, Any]] = json.loads(
            self._column("pending_write_json") or "{}"
        )
        for domain, entry in list(pending.items()):
            target = entry["value"]
            try:
                result = await put(domain, target)
            except Exception:
                report[domain] = "unsynced"
                continue
            # 重放期间再编辑：仅当 pending 里的 local_write_id 未变才清除
            latest: dict[str, Any] = json.loads(
                self._column("pending_write_json") or "{}"
            )
            if latest.get(domain, {}).get("local_write_id") == entry["local_write_id"]:
                pending_latest = dict(latest)
                pending_latest.pop(domain, None)
                self._mutate_columns(
                    pending_write_json=json.dumps(pending_latest, ensure_ascii=False),
                    has_unsynced_write=1 if pending_latest else 0,
                )
            self.refresh_from_cloud(
                domain, int(result.get("pref_version", 0)), target
            )
            report[domain] = "synced"
        return report

    # —— 离线暂存 ——

    def stage_offline_write(
        self, domain: str, value: dict[str, Any] | list[str]
    ) -> str:
        """断网写暂存（完整目标值＋local_write_id＋written_at），不静默丢失。"""
        local_write_id = secrets.token_hex(8)
        pending: dict[str, dict[str, Any]] = json.loads(
            self._column("pending_write_json") or "{}"
        )
        pending[domain] = {
            "value": value,
            "local_write_id": local_write_id,
            "written_at": dt.datetime.now(dt.UTC).isoformat(),
        }
        self._mutate_columns(
            pending_write_json=json.dumps(pending, ensure_ascii=False),
            has_unsynced_write=1,
        )
        self._memo.pop(domain, None)
        return local_write_id

    def pending_writes(self) -> dict[str, PendingWrite]:
        raw = self._pending_raw()
        return {
            domain: PendingWrite(
                domain=domain,
                value=entry["value"],
                local_write_id=entry["local_write_id"],
                written_at=entry["written_at"],
            )
            for domain, entry in raw.items()
        }

    def has_unsynced_write(self) -> bool:
        return bool(self._column("has_unsynced_write"))

    def fetched_at(self) -> str | None:
        value = self._column("fetched_at")
        return str(value) if value is not None else None

    # —— SQLite 基础 ——

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _row(self) -> sqlite3.Row | None:
        with contextlib.closing(self._connect()) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM system_preference_cache WHERE account_id=?",
                (self._account_id,),
            ).fetchone()
            return row if isinstance(row, sqlite3.Row) else None

    def _column(self, name: str) -> Any:
        row = self._row()
        return None if row is None else row[name]

    def _read_payload(self) -> dict[str, Any]:
        raw = self._column("payload_json")
        return json.loads(raw) if raw else {}

    def _pending_raw(self) -> dict[str, dict[str, Any]]:
        raw = self._column("pending_write_json")
        return json.loads(raw) if raw else {}

    def _ensure_row(self, conn: sqlite3.Connection) -> None:
        conn.execute(
            "INSERT OR IGNORE INTO system_preference_cache"
            " (account_id, payload_json, pref_version, pending_write_json,"
            "  has_unsynced_write, fetched_at)"
            " VALUES (?, '{}', 0, '{}', 0, ?)",
            (self._account_id, dt.datetime.now(dt.UTC).isoformat()),
        )

    def _mutate(self, fn: Callable[[dict[str, Any]], None]) -> None:
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._ensure_row(conn)
                payload = json.loads(
                    conn.execute(
                        "SELECT payload_json FROM system_preference_cache"
                        " WHERE account_id=?",
                        (self._account_id,),
                    ).fetchone()[0]
                )
                fn(payload)
                conn.execute(
                    "UPDATE system_preference_cache SET payload_json=?"
                    " WHERE account_id=?",
                    (json.dumps(payload, ensure_ascii=False), self._account_id),
                )

    def _mutate_columns(self, **columns: Any) -> None:
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._ensure_row(conn)
                sets = ", ".join(f"{k}=?" for k in columns)
                conn.execute(
                    f"UPDATE system_preference_cache SET {sets} WHERE account_id=?",
                    (*columns.values(), self._account_id),
                )


# ---------------------------------------------------------------------------
# 偏好中间件（§9.3）
# ---------------------------------------------------------------------------


class PreferenceMiddleware(MiddlewareBase):
    """每轮应用偏好：参数合并＋窗口钳位＋压缩三规则的产品事件面。

    - 在途不中断、本轮参数字段不变：合并只发生在 ``on_reply`` 入口一次，
      ``next_handler`` 事件流期间不重读偏好（US-CLI-25 判据）。
    - 压缩可见：``on_compress_context`` 前后记消息条数，入流推
      ``context_compacted`` 产品事件（含「已压缩 N 条」计数）。
    - 压缩失败：``compression_fallback_to_truncation=False`` 时官方抛错，
      本中间件映射 ``CONTEXT_COMPRESSION_FAILED`` 产品事件后原样上抛
      （不静默截断，§9.4）。
    """

    def __init__(
        self,
        preference_of: Callable[[str, int], RoundPreference | None],
        level_map_of: Callable[[str], dict[str, dict[str, Any]] | None] | None = None,
    ) -> None:
        self._preference_of = preference_of
        self._level_map_of = level_map_of or (lambda _model_name: None)
        self._product_events: list[CustomEvent] = []

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[[], AsyncGenerator[Any, None]],
    ) -> AsyncGenerator[Any, None]:
        pref = self._preference_of(agent.model.model, agent.model.context_size)
        if pref is not None:
            updates = translate_preference(pref, self._level_map_of(agent.model.model))
            agent.model.parameters = merge_parameters(agent.model.parameters, updates)
            if pref.window_tokens is not None:
                clamp = clamp_window(pref.window_tokens, agent.model.context_size)
                agent.context_config = ContextConfig(
                    **{
                        **agent.context_config.model_dump(),
                        "trigger_ratio": clamp.trigger_ratio,
                        "reserve_ratio": clamp.reserve_ratio,
                        "context_buffer_ratio": clamp.context_buffer_ratio,
                        "compression_fallback_to_truncation": False,
                    }
                )
        # 平台硬规则（§9.4「调小不静默丢」）：压缩失败宁可报错——无论本轮
        # 是否有窗口偏好，截断回退一律关闭
        if agent.context_config.compression_fallback_to_truncation:
            agent.context_config = agent.context_config.model_copy(
                update={"compression_fallback_to_truncation": False}
            )
        try:
            async for event in next_handler():
                yield event
                while self._product_events:
                    yield self._product_events.pop(0)
        except Exception as exc:
            if _is_compression_failure(exc):
                self._product_events.append(
                    CustomEvent(
                        name="context_compaction_failed",
                        value={
                            "code": CONTEXT_COMPRESSION_FAILED,
                            "detail": "请新建会话或调大窗口（不静默截断）",
                        },
                    )
                )
            while self._product_events:
                yield self._product_events.pop(0)
            raise

    async def on_compress_context(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Awaitable[None]],
    ) -> None:
        before = len(agent.state.context)
        try:
            await next_handler()
        except Exception as exc:
            if _is_compression_failure(exc):
                # 官方 fallback=False 时压缩失败抛错：映射产品错误码后上抛
                raise ContextCompressionError(
                    f"{CONTEXT_COMPRESSION_FAILED}: {exc}"
                ) from exc
            raise
        removed = before - len(agent.state.context)
        if removed > 0:
            self._product_events.append(
                CustomEvent(
                    name="context_compacted",
                    value={
                        "removed_messages": removed,
                        "kept_messages": len(agent.state.context),
                        "detail": f"已压缩 {removed} 条历史",
                    },
                )
            )


class ContextCompressionError(RuntimeError):
    """压缩失败（不静默截断；错误码 CONTEXT_COMPRESSION_FAILED）。"""


def _is_compression_failure(exc: Exception) -> bool:
    text = str(exc).lower()
    return (
        isinstance(exc, ContextCompressionError)
        or "compress" in text
        or "truncat" in text
    )


def build_preference_middleware_factory(
    store: PreferenceStore,
    level_map_provider: Callable[[str], dict[str, dict[str, Any]] | None] | None = None,
) -> Callable[[str, str, str], Awaitable[list[MiddlewareBase]]]:
    """``extra_agent_middlewares`` 工厂（user_id/agent_id/session_id 三参形制）。

    与记忆中间件同点挂接（§8.7/§8.12 先例）；ReMe 记忆链注入实例不经
    ``agent.model``，不受本中间件影响（§9.9 末行：注入实例思考恒 False）。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str
    ) -> list[MiddlewareBase]:
        def preference_of(model_name: str, context_size: int) -> RoundPreference | None:
            return store.current_preference(model_name)

        def level_map_of(
            model_name: str,
        ) -> dict[str, dict[str, Any]] | None:
            return level_map_provider(model_name) if level_map_provider else None

        return [PreferenceMiddleware(preference_of, level_map_of)]

    return factory
