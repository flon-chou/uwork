"""会话标题投影与手动改名（2026-12 会话运行时整改，裁定 13 修订）。

- 标题生成唯一机制＝AgentScope 官方自动命名：建会话不传 name，官方在首轮回复
  持久化后锁内生成并落地 name；内核不自造命名任务、不生成标题。
- 官方 name 仍为时间戳占位期间（公开读面 ``config.naming.auto=True``），内核
  显示临时标题投影：读时从首条 send 载荷派生，不新增存储、不写官方 name。
  清洗/截断规则见 ``clean_title``。
- ``title_source`` 是投影缓存：temp=官方名仍占位；auto=观察到官方命名已落地；
  manual=用户经产品端点改名。读路径 temp→auto，manual 不降级。
- 手动改名走官方 PATCH sessions（``rename_session``）；「手动后不再自动覆盖」
  由官方 PATCH name 即 ``naming.auto=False`` 的终局化语义承接。
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import regex  # type: ignore[import-untyped]

from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.session.contract import ChatSendPayload

UNNAMED_TITLE = "未命名会话"
MAX_TITLE_GRAPHEMES = 200
MAX_MANUAL_TITLE_GRAPHEMES = 50
CHAT_SESSION_TITLE_INVALID = "CHAT_SESSION_TITLE_INVALID"

logger = logging.getLogger(__name__)


class SessionTitleInvalid(ValueError):
    """手动改名不合法（空或超出 1–50 字素簇）。"""

    code = CHAT_SESSION_TITLE_INVALID


def grapheme_clusters(text: str) -> list[str]:
    """UAX #29 扩展字素簇（regex ``\\X``）；不自造字素切分。"""
    return [str(item) for item in regex.findall(r"\X", text)]


def grapheme_count(text: str) -> int:
    return len(grapheme_clusters(text))


def clean_title(text: str, *, limit: int = MAX_TITLE_GRAPHEMES) -> str:
    """清洗并截断临时标题；空文本返回「未命名会话」。"""
    collapsed = str(regex.sub(r"\s+", " ", text)).strip()
    if collapsed == "":
        return UNNAMED_TITLE
    clusters = grapheme_clusters(collapsed)
    if len(clusters) <= limit:
        return collapsed
    # 存储上限含省略号：保留 limit-1 个簇再追加「…」，避免超出登记上限。
    return "".join(clusters[: max(limit - 1, 0)]) + "…"


def validate_manual_title(text: str) -> str:
    """手动改名校验并返回去首尾空白的标题。"""
    trimmed = text.strip()
    count = grapheme_count(trimmed)
    if count < 1 or count > MAX_MANUAL_TITLE_GRAPHEMES:
        raise SessionTitleInvalid("会话标题须为 1–50 个字符")
    return trimmed


class SessionTitleStore:
    """``business_space_session.title_source`` 投影缓存与临时标题派生。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._ready: bool | None = None

    def source_of(self, session_id: str) -> str | None:
        if not self._ensure_ready():
            return None
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT title_source FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
        return str(row[0]) if row is not None else None

    def projected_title(
        self,
        account_id: str,
        session_id: str,
        *,
        official_name: str,
        naming_auto: bool,
    ) -> tuple[str, str | None]:
        """读时投影：auto=True 显示临时标题；落地后显示官方 name 并更新缓存。"""
        source = self.source_of(session_id)
        if naming_auto:
            return self._temp_title(account_id, session_id), source
        if source == "temp":
            self._set_auto_if_temp(session_id)
            source = "auto"
        name = official_name.strip()
        return (name or self._temp_title(account_id, session_id)), source

    def set_manual(self, session_id: str) -> bool:
        if not self._ensure_ready():
            return False
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_space_session SET title_source='manual'"
                " WHERE session_id=?",
                (session_id,),
            )
        return cursor.rowcount > 0

    def _set_auto_if_temp(self, session_id: str) -> bool:
        if not self._ensure_ready():
            return False
        with tx_db(self._db_path) as conn:
            cursor = conn.execute(
                "UPDATE business_space_session SET title_source='auto'"
                " WHERE session_id=? AND title_source='temp'",
                (session_id,),
            )
        return cursor.rowcount > 0

    def _temp_title(self, account_id: str, session_id: str) -> str:
        """首条 send 载荷派生临时标题；无载荷/空文本按「未命名会话」。"""
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                "SELECT payload_json FROM business_chat_dispatch WHERE account_id=?"
                " AND owner_type='session' AND owner_id=? AND operation='send'"
                " ORDER BY created_at, client_message_id LIMIT 1",
                (account_id, session_id),
            ).fetchone()
        if row is None:
            return UNNAMED_TITLE
        try:
            payload = ChatSendPayload.model_validate_json(str(row[0]))
        except ValueError:
            return UNNAMED_TITLE
        return clean_title(payload.text)

    def _ensure_ready(self) -> bool:
        if self._ready is True:
            return True
        try:
            with connect_db(self._db_path) as conn:
                table = conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table'"
                    " AND name='business_space_session'"
                ).fetchone()
                if table is None:
                    return False
                columns = {
                    str(row[1])
                    for row in conn.execute("PRAGMA table_info(business_space_session)")
                }
                self._ready = "title_source" in columns
        except Exception:
            return False
        return self._ready


class SessionRenameService:
    """手动改名编排（会话行菜单与聊天顶栏共用）。"""

    def __init__(
        self,
        *,
        db_path: Path,
        official: Any,
        on_renamed: Any = None,
    ) -> None:
        self._store = SessionTitleStore(db_path)
        self._official = official
        self._on_renamed = on_renamed

    async def rename_manual(self, session_id: str, name: str) -> dict[str, Any]:
        title = validate_manual_title(name)
        view = await self._official.locate_session(session_id)
        if view is None:
            raise LookupError(session_id)
        agent_id = str(view.get("agent_id") or _agent_id_of(view))
        await self._official.rename_session(agent_id, session_id, title)
        self._store.set_manual(session_id)
        if self._on_renamed is not None:
            try:
                await self._on_renamed(session_id, title)
            except Exception:  # 推送失败不反向失败改名；下一轮扫描补发
                logger.warning("标题变更推送失败 session=%s", session_id, exc_info=True)
        return {
            "session_id": session_id,
            "title": title,
            "title_source": "manual",
        }


def _agent_id_of(view: dict[str, Any]) -> str:
    session = view.get("session", view)
    return str(session.get("agent_id") or view.get("agent_id") or "")


def official_name_of(item: dict[str, Any]) -> str:
    """官方会话 name（config.name 优先）；缺形空串，UI 兜底「未命名会话」。"""
    session = item.get("session", item)
    config = session.get("config", {})
    if isinstance(config, dict) and isinstance(config.get("name"), str):
        return str(config["name"])
    name = session.get("name")
    return str(name) if isinstance(name, str) else ""


def naming_auto_of(item: dict[str, Any]) -> bool:
    """官方公开读面 ``config.naming.auto``：True＝官方名仍是占位（§8.17.5）。"""
    session = item.get("session", item)
    config = session.get("config", {})
    naming = config.get("naming") if isinstance(config, dict) else None
    return bool(naming.get("auto")) if isinstance(naming, dict) else False