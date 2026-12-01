"""记忆单例注册表（T-a05；US-CLI-18；§8.7）。

- 根目录＝数据根账号层 ``memory/<space_id>/.reme``（官方 ReMe 中间件按此
  目录隔离；不在 ``spaces/`` 下——防被文件工具或备份误扫）。
- 单例：``registry[space_id]=(实例, 引用计数)``，同一空间进程内只允许一个
  官方 ``ReMeMiddleware`` 实例（**禁止每轮新建**——会并发写坏同一存储）；
  最后一个引用释放时显式 ``close``（官方公开拆除面）。
- 写入门禁：非 active 状态（归档 status='archived' 等）空间
  ``acquire`` 返回 None——不装配、不写入（否则删除空间后的残留会话仍会往
  其记忆库追加）。
- 跨空间绝不串忆由「不同目录＋不同实例」双保证（目录级物理隔离，
  ``space_id`` 只作目录名不参与检索条件）。

装配工厂（``build_memory_middleware_factory``）供 ``extra_agent_middlewares``
按会话装配；写回模型经模型网关注入（模型/凭据链就绪后接线，本模块不建
第二出网点）。
"""

from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

from agentscope.middleware import ReMeMiddleware

_REME_DIR_NAME = ".reme"

# 短 ID 形状（§2.3.1）：base32 小写字母数字（服务端 _new_space_id 生成面）。
# 删除目录前校验，防恶意值经 ``account_dir/"memory"/space_id`` 拼接逃逸
# （T17 P2-1 纵深防御）：``/``、``\``、``..``、绝对路径均因字符面不符被拒。
_SPACE_ID_CHARS = frozenset("abcdefghijklmnopqrstuvwxyz234567")


def _require_safe_space_id(space_id: str) -> None:
    """校验 space_id 短 ID 形状；空值或字符面外（含路径分隔符/..）抛 ValueError。"""
    if not space_id or not set(space_id) <= _SPACE_ID_CHARS:
        raise ValueError(f"非法 space_id：{space_id!r}")


class MemoryRegistry:
    """按 space_id 的官方 ReMe 中间件单例注册表（§8.7）。"""

    def __init__(self, account_dir: Path) -> None:
        self.account_dir = account_dir
        self._entries: dict[str, tuple[ReMeMiddleware, int]] = {}

    def memory_root(self, space_id: str) -> Path:
        """空间记忆根（§8.7 根目录行；space_id 只作目录名）。"""
        return self.account_dir / "memory" / space_id / _REME_DIR_NAME

    def acquire(self, space_id: str, *, space_status: str = "active") -> ReMeMiddleware | None:
        """取空间记忆实例（引用计数＋1）；非 active 状态（归档等）不装配（写入门禁）。

        同一空间重复 acquire 返回同一实例（单例）；构造为惰性启动（官方
        ReMe 应用首个钩子时才启动），注册表只负责实例与生命周期。
        """
        if space_status != "active":
            return None  # §8.7 写入门禁：不装配、不写入
        entry = self._entries.get(space_id)
        if entry is None:
            root = self.memory_root(space_id)
            root.mkdir(parents=True, exist_ok=True)
            entry = (ReMeMiddleware(workspace_dir=str(root)), 0)
            self._entries[space_id] = entry
        instance, count = entry
        self._entries[space_id] = (instance, count + 1)
        return instance

    async def release(self, space_id: str) -> None:
        """释放一次引用；末引用显式关闭官方实例（§8.7 单例行）。"""
        entry = self._entries.get(space_id)
        if entry is None:
            return
        instance, count = entry
        if count <= 1:
            del self._entries[space_id]
            await instance.close()
        else:
            self._entries[space_id] = (instance, count - 1)

    async def close_space(self, space_id: str) -> None:
        """删除语义强制关闭（§8.15）：不看 refcount，摘除并关闭官方实例。

        普通对话未释放的 acquire 引用不构成删除门禁——空间行删除前必须
        实际关闭该空间持有的记忆实例。
        """
        entry = self._entries.pop(space_id, None)
        if entry is not None:
            await entry[0].close()

    def cleanup_directory(self, space_id: str) -> None:
        """清理空间记忆目录（§8.15：删对应空间行之前执行）。

        只删内核管理的 ``memory/<space_id>`` 子树；用户绑定文件夹与磁盘
        文件不在此范围内。目录不存在视为已清理。space_id 先过短 ID 形状
        校验（T17 P2-1 纵深防御）：非法形状抛 ValueError，不删任何东西。
        """
        _require_safe_space_id(space_id)
        root = self.account_dir / "memory" / space_id
        if root.exists():
            shutil.rmtree(root)

    def refcount(self, space_id: str) -> int:
        """当前引用计数（0=无实例；测试与观测面）。"""
        return self._entries.get(space_id, (None, 0))[1] or 0

    async def aclose(self) -> None:
        """全表关闭（切账号/停机语义：显式关闭每个实例）。"""
        for space_id in list(self._entries):
            await self.release(space_id)


def build_memory_middleware_factory(
    resolve_binding: Callable[[str], tuple[str, str] | None],
    registry: MemoryRegistry,
) -> Callable[..., Any]:
    """装配工厂（create_app extra_agent_middlewares 公开签名，§8.7 注入行）。

    ``resolve_binding(session_id)`` 返回该会话所属空间的 ``(space_id,
    status)``（active/archived；None=无绑定/空间已删除）；非 active 状态与
    无绑定返回空装配（不装配即不写入）。供模型网关注入链就绪后的正式接线使用。
    """

    async def factory(
        user_id: str, agent_id: str, session_id: str, workspace: Any
    ) -> list[ReMeMiddleware]:
        binding = resolve_binding(session_id)
        if binding is None:
            return []
        space_id, status = binding
        instance = registry.acquire(space_id, space_status=status)
        return [instance] if instance is not None else []

    return factory
