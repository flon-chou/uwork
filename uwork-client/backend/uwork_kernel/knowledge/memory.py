"""记忆单例注册表（T-a05；US-CLI-18；§8.7/§8.19.1）。

- 根目录＝数据根账号层 ``memory/<scope>/.reme``：自定义空间按自身 space_id
  隔离，默认对话域以保留标识 ``default`` 供全部 kind=default 会话共享。
- 单例：``registry[scope]=(实例, 引用计数)``，同一作用域进程内只允许一个
  官方 ``ReMeMiddleware`` 实例（**禁止每轮新建**——会并发写坏同一存储）；
  最后一个引用释放时显式 ``close``（官方公开拆除面）。
- 模型注入：按作用域构造时经官方公开参数 ``ReMeMiddleware.Parameters`` 注入
  账号级记忆模型（对话）与账号级向量模型（嵌入）；两模型实例固定于构造、
  不取自 Agent。会话轮装配降级为空装配并写审计（不阻断整轮）；注册表直调
  与主动操作（整理/重建索引）仍显式拒绝（§8.19.1）。
- 轮归属：记忆模型在其每轮执行上下文内自行种入 ``reply_hint``（写回归属当前轮）。
- 写入门禁：非 active 状态空间 ``acquire`` 返回 None——不装配、不写入。
- 独占：整理/重建索引经 ``exclusive`` 独占该作用域目录（与写回中间件实例互斥）。
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import shutil
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.middleware import ReMeMiddleware

from uwork_kernel.model.config import (
    MEMORY_MODEL_REQUIRED,
    AccountMemoryModels,
    MemoryModels,
    ModelConfigUnavailable,
)
from uwork_kernel.model.descriptor import REASON_MODEL_UNAVAILABLE
from uwork_kernel.platform.audit import AuditWriter
from uwork_kernel.platform.db import connect_db
from uwork_kernel.platform.runtime_auth import RuntimeAuthState

_REME_DIR_NAME = ".reme"
_RESUME_EVENT_TYPES = frozenset({"USER_CONFIRM_RESULT", "EXTERNAL_EXECUTION_RESULT"})
MEMORY_ASSEMBLY_DEGRADED_EVENT = "memory.assembly_degraded"
MEMORY_DEFAULT_SCOPE = "default"
"""默认对话共享域保留标识（§8.7：kind=default 会话与默认空间 id 解析到此）。"""

logger = logging.getLogger("uwork_kernel.knowledge.memory")

# 短 ID 形状（§2.3.1）：base32 小写字母数字（服务端 _new_space_id 生成面）。
# 删除目录前校验，防恶意值经 ``account_dir/"memory"/space_id`` 拼接逃逸
# （T17 P2-1 纵深防御）：``/``、``\``、``..``、绝对路径均因字符面不符被拒。
_SPACE_ID_CHARS = frozenset("abcdefghijklmnopqrstuvwxyz234567")

ModelsFactory = Callable[[], Awaitable[MemoryModels]]
ReleaseHook = Callable[[], Awaitable[None]]


def _require_safe_space_id(space_id: str) -> None:
    """校验 space_id 短 ID 形状；空值或字符面外（含路径分隔符/..）抛 ValueError。"""
    if not space_id or not set(space_id) <= _SPACE_ID_CHARS:
        raise ValueError(f"非法 space_id：{space_id!r}")


def resolve_memory_scope(space_id: str, kind: str) -> str:
    """记忆作用域解析：kind=default → 默认对话共享域；自定义空间 → 自身。"""
    return MEMORY_DEFAULT_SCOPE if kind == "default" else space_id


def _event_type(value: Any) -> str:
    return str(getattr(value, "type", "") or "")


class MemoryMiddleware(ReMeMiddleware):
    """官方 ReMe 中间件子类：每轮执行上下文内为注入模型种入当前轮归属。"""

    def __init__(
        self,
        *,
        workspace_dir: str,
        models: MemoryModels,
        release: ReleaseHook,
    ) -> None:
        super().__init__(
            workspace_dir=workspace_dir,
            parameters=ReMeMiddleware.Parameters(
                chat_model=models.chat_model,
                embedding_model=models.embedding_model,
            ),
        )
        self._chat_model = models.chat_model
        self._embedding_model = models.embedding_model
        self._release = release

    def _bind_reply_hint(self, reply_id: str) -> None:
        """种入记忆模型与向量模型的轮归属槽位（网关 X-UWork-Reply-Id 同源）。"""
        for model in (self._chat_model, self._embedding_model):
            if hasattr(model, "reply_hint"):
                model.reply_hint = reply_id

    async def on_reply(
        self,
        agent: Any,
        input_kwargs: dict[str, Any],
        next_handler: Callable[..., Any],
    ) -> AsyncGenerator[Any, None]:
        inputs = input_kwargs.get("inputs")
        if _event_type(inputs) in _RESUME_EVENT_TYPES:
            # 续接轮不发 REPLY_START：沿用官方 AgentState 上既有轮标识
            reply_id = str(getattr(getattr(agent, "state", None), "reply_id", "") or "")
            if reply_id:
                self._bind_reply_hint(reply_id)
        stream = super().on_reply(agent, input_kwargs, next_handler)
        try:
            async for event in stream:
                if _event_type(event) == "REPLY_START":
                    reply_id = str(getattr(event, "reply_id", "") or "")
                    if reply_id:
                        self._bind_reply_hint(reply_id)
                yield event
        finally:
            try:
                await stream.aclose()
            finally:
                await self._release()


@dataclass(frozen=True, slots=True)
class MemoryExclusive:
    """空间目录独占句柄（整理/重建索引期间独占该空间 ReMe 目录）。"""

    space_id: str
    root: Path
    models: MemoryModels


@dataclass(frozen=True, slots=True)
class MemoryLease:
    """空间目录变更租约（条目文件操作与索引重建；不解析模型）。"""

    space_id: str
    root: Path


class MemoryRegistry:
    """按记忆作用域（default 或 space_id）的官方 ReMe 中间件单例注册表（§8.7）。"""

    def __init__(
        self,
        account_dir: Path,
        *,
        models_factory: ModelsFactory | None = None,
    ) -> None:
        self.account_dir = account_dir
        self._models_factory = models_factory
        self._entries: dict[str, tuple[MemoryMiddleware, int]] = {}
        self._exclusive: set[str] = set()
        self._condition = asyncio.Condition()

    def memory_root(self, space_id: str) -> Path:
        """记忆作用域根（§8.7 根目录行；作用域标识只作目录名）。"""
        return self.account_dir / "memory" / space_id / _REME_DIR_NAME

    async def acquire(
        self, space_id: str, *, space_status: str = "active"
    ) -> MemoryMiddleware | None:
        """取空间记忆实例（引用计数＋1）；非 active 或整理独占期不装配。

        同一空间重复 acquire 返回同一实例（单例）；构造时注入账号级记忆模型
        与向量模型（缺失或不可用显式拒绝，抛 ModelConfigUnavailable）。
        整理独占期间暂停装配（返回 None，不新开 ReMe 应用）。
        """
        if space_status != "active":
            return None  # §8.7 写入门禁：不装配、不写入
        async with self._condition:
            if space_id in self._exclusive:
                return None
            entry = self._entries.get(space_id)
            if entry is not None:
                self._entries[space_id] = (entry[0], entry[1] + 1)
                return entry[0]
            models = await self.resolve_models()
            root = self.memory_root(space_id)
            root.mkdir(parents=True, exist_ok=True)
            space = space_id

            async def release() -> None:
                await self.release(space)

            instance = MemoryMiddleware(
                workspace_dir=str(root), models=models, release=release
            )
            self._entries[space_id] = (instance, 1)
            return instance

    async def release(self, space_id: str) -> None:
        """释放一次引用；末引用显式关闭官方实例（§8.7 单例行）。"""
        async with self._condition:
            entry = self._entries.get(space_id)
            if entry is None:
                return
            instance, count = entry
            if count <= 1:
                del self._entries[space_id]
                await instance.close()
            else:
                self._entries[space_id] = (instance, count - 1)
            self._condition.notify_all()

    async def resolve_models(self) -> MemoryModels:
        """解析账号级记忆模型与向量模型；未提供工厂显式拒绝。"""
        if self._models_factory is None:
            raise ModelConfigUnavailable(
                MEMORY_MODEL_REQUIRED, "账号级记忆模型未配置"
            )
        return await self._models_factory()

    @asynccontextmanager
    async def _hold_exclusive(self, space_id: str) -> AsyncIterator[Path]:
        async with self._condition:
            if space_id in self._exclusive:
                raise RuntimeError(f"空间记忆已被独占：{space_id}")
            self._exclusive.add(space_id)
            while self._entries.get(space_id, (None, 0))[1] > 0:
                await self._condition.wait()
            entry = self._entries.pop(space_id, None)
            if entry is not None:
                await entry[0].close()
        try:
            yield self.memory_root(space_id)
        finally:
            async with self._condition:
                self._exclusive.discard(space_id)
                self._condition.notify_all()

    @asynccontextmanager
    async def exclusive(self, space_id: str) -> AsyncIterator[MemoryExclusive]:
        """独占空间目录（§8.19.1 整理与写回中间件互斥；整理期间暂停装配）。"""
        async with self._hold_exclusive(space_id) as root:
            models = await self.resolve_models()
            yield MemoryExclusive(space_id=space_id, root=root, models=models)

    @asynccontextmanager
    async def mutation_lease(self, space_id: str) -> AsyncIterator[MemoryLease]:
        """条目变更租约：等待引用计数归零并关闭实例，不解析模型。"""
        async with self._hold_exclusive(space_id) as root:
            yield MemoryLease(space_id=space_id, root=root)

    async def close_space(self, space_id: str) -> None:
        """删除语义强制关闭（§8.15）：不看 refcount，摘除并关闭官方实例。"""
        async with self._condition:
            entry = self._entries.pop(space_id, None)
            if entry is not None:
                await entry[0].close()
            self._condition.notify_all()

    def cleanup_directory(self, space_id: str) -> None:
        """清理空间遗留记忆目录（§8.15：删对应空间行之前执行）。

        只删内核管理的 ``memory/<space_id>`` 子树；保留标识 ``default`` 永不按
        空间清理（默认对话域只由显式清空端点清除）；非法短 ID 形状抛 ValueError。
        """
        _require_safe_space_id(space_id)
        if space_id == MEMORY_DEFAULT_SCOPE:
            raise ValueError("默认对话域不可按空间删除清理")
        root = self.account_dir / "memory" / space_id
        if root.exists():
            shutil.rmtree(root)

    def refcount(self, space_id: str) -> int:
        """当前引用计数（0=无实例；测试与观测面）。"""
        return self._entries.get(space_id, (None, 0))[1] or 0

    async def aclose(self) -> None:
        """全表关闭（切账号/停机语义：显式关闭每个实例）。"""
        async with self._condition:
            entries = list(self._entries.values())
            self._entries.clear()
            for instance, _ in entries:
                await instance.close()
            self._condition.notify_all()


class MemoryAssemblyAudit:
    """记忆装配降级审计：端侧哈希链 business_audit_outbox，载荷仅元数据零正文。"""

    def __init__(self, db_path: Path) -> None:
        self._db_path = db_path
        self._writer = AuditWriter()

    def record(
        self, *, reason: str, error_class: str, space_id: str, session_id: str
    ) -> None:
        payload: dict[str, object] = {
            "reason": reason,
            "error_class": error_class,
            "space_id": space_id,
            "session_id": session_id,
        }
        with connect_db(self._db_path) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                self._writer.append(conn, MEMORY_ASSEMBLY_DEGRADED_EVENT, payload)
                conn.commit()
            except Exception:
                conn.rollback()
                raise


def _degradation_reason(exc: Exception) -> str:
    reason = getattr(exc, "reason", None)
    return reason if isinstance(reason, str) and reason else REASON_MODEL_UNAVAILABLE


def _record_degraded(
    audit: MemoryAssemblyAudit | None, exc: Exception, space_id: str, session_id: str
) -> None:
    if audit is None:
        return
    try:
        audit.record(
            reason=_degradation_reason(exc),
            error_class=type(exc).__name__,
            space_id=space_id,
            session_id=session_id,
        )
    except Exception as audit_exc:
        # 审计落盘失败不阻断整轮装配（降级语义仍生效；只记异常类名，零正文）
        logger.warning(
            "memory.assembly_degraded_audit_failed error_class=%s",
            type(audit_exc).__name__,
        )


def build_memory_middleware_factory(
    resolve_binding: Callable[..., Any],
    registry: MemoryRegistry,
    *,
    audit: MemoryAssemblyAudit | None = None,
) -> Callable[..., Awaitable[list[MemoryMiddleware]]]:
    """装配工厂（create_app extra_agent_middlewares 公开签名，§8.7 注入行）。

    ``resolve_binding(user_id, agent_id, session_id)`` 返回该会话所属空间的
    ``(scope, status)``（可为协程；None=无绑定/空间已删除）；非 active
    状态与无绑定返回空装配（不装配即不写入）。模型解析或构造异常按 §8.19.1
    降级为空装配并写审计事件（不阻断整轮）。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any = None
    ) -> list[MemoryMiddleware]:
        binding = resolve_binding(user_id, agent_id, session_id)
        if inspect.isawaitable(binding):
            binding = await binding
        if binding is None:
            return []
        scope, status = binding
        try:
            instance = await registry.acquire(scope, space_status=status)
        except Exception as exc:
            _record_degraded(audit, exc, scope, session_id)
            return []
        return [instance] if instance is not None else []

    return factory


def build_account_memory_wiring(
    account_dir: Path,
    spaces_manager: Any,
    server_url: str,
    auth_state: RuntimeAuthState,
) -> tuple[MemoryRegistry, Callable[..., Awaitable[list[MemoryMiddleware]]]]:
    """账号级记忆装配：模型解析工厂＋会话空间绑定解析＋中间件工厂。"""
    models = AccountMemoryModels(server_url, auth_state=auth_state)
    registry = MemoryRegistry(account_dir, models_factory=models.resolve)

    def resolve_binding(
        user_id: str, agent_id: str, session_id: str
    ) -> tuple[str, str] | None:
        with connect_db(account_dir / "platform.db") as conn:
            row = conn.execute(
                "SELECT space_id FROM business_space_session WHERE session_id=?",
                (session_id,),
            ).fetchone()
        if row is None:
            return None
        try:
            space = spaces_manager.get_space(str(row[0]))
        except LookupError:
            return None
        return resolve_memory_scope(space.id, space.kind), space.status

    return registry, build_memory_middleware_factory(
        resolve_binding,
        registry,
        audit=MemoryAssemblyAudit(account_dir / "platform.db"),
    )
