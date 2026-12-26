"""记忆单例注册表与空间隔离判据（T-a05；US-CLI-18；§8.7/§8.19.1）。

- 单例：同一 space_id 重复 acquire 返回同一官方 ReMeMiddleware 实例
  （registry[space_id]=(实例, 引用计数)；禁止每轮新建——会并发写坏存储）；
  最后一个引用释放时显式 ``close``（官方公开拆除面）。
- 写入门禁：归档/回收站空间 acquire 返回 None（不装配、不写入）。
- 模型注入：acquire 构造时经注册表模型工厂取账号级记忆模型与向量模型；
  未提供模型工厂显式拒绝（MEMORY_MODEL_REQUIRED）。
- 独占：整理独占空间目录期间暂停装配；引用释放后独占方可进入。
- 跨空间零命中负例（必测）：A 空间写入记忆卡（官方 daily 卡片格式，经
  官方 index_update_loop 索引），B 空间经官方 memory_search 工具检索恒
  零命中；同 workspace_dir 反例证明隔离由「不同目录」保证。

记忆写入经 ReMe 官方卡片面（markdown in daily dir，官方文件监视器索引），
检索经官方 ``list_tools()`` 暴露的 ``memory_search`` 工具——全程官方公开面。
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest
from agentscope.middleware import ReMeMiddleware

from tests.support.memory_models import stub_models_factory
from uwork_kernel.knowledge.memory import (
    MEMORY_DEFAULT_SCOPE,
    MemoryRegistry,
    resolve_memory_scope,
)
from uwork_kernel.model.config import MEMORY_MODEL_REQUIRED, ModelConfigUnavailable

ACCOUNT = "qz4m2xk7ab3c"


def _text_of(result: object) -> str:
    blocks = getattr(result, "content", [])
    return "".join(b.text for b in blocks if hasattr(b, "text"))


async def _search_hit(middleware: ReMeMiddleware, query: str, *, timeout_s: float = 15) -> bool:
    """经官方 memory_search 工具检索（等待官方文件监视器完成索引）。"""
    (tool,) = await middleware.list_tools()
    deadline = asyncio.get_event_loop().time() + timeout_s
    while asyncio.get_event_loop().time() < deadline:
        result = await tool(query=query, limit=5)
        if "no relevant memories" not in _text_of(result):
            return True
        await asyncio.sleep(0.5)
    return False


def _write_card(middleware: ReMeMiddleware, marker: str) -> None:
    """按官方 daily 卡片面写入记忆卡（auto_memory 的落盘形态；测试直写）。"""
    vault = Path(middleware._workspace_dir)  # noqa: SLF001 —— 测试内取官方实例构造参数
    daily = vault / "daily"
    daily.mkdir(parents=True, exist_ok=True)
    (daily / "2026-11-23.md").write_text(
        f"# 记忆卡\n\n- 空间专属标记 {marker}\n", encoding="utf-8"
    )


def _registry(account_dir: Path) -> MemoryRegistry:
    return MemoryRegistry(account_dir, models_factory=stub_models_factory)


async def test_singleton_refcount_and_explicit_close(tmp_path: Path) -> None:
    """单例注册表：同空间同实例、引用计数、末引用显式关闭。"""
    registry = _registry(tmp_path)
    first = await registry.acquire("spaaaaaaaaaa01")
    second = await registry.acquire("spaaaaaaaaaa01")
    assert isinstance(first, ReMeMiddleware)
    assert first is second  # 单例：禁每轮新建（§8.7）
    assert registry.refcount("spaaaaaaaaaa01") == 2

    other = await registry.acquire("spaaaaaaaaaa02")
    assert other is not first  # 不同空间不同实例（目录级物理隔离）

    await registry.release("spaaaaaaaaaa01")
    assert registry.refcount("spaaaaaaaaaa01") == 1
    third = await registry.acquire("spaaaaaaaaaa01")
    assert third is first  # 仍有引用时不重建（引用计数归零前恒同实例）

    await registry.release("spaaaaaaaaaa01")
    await registry.release("spaaaaaaaaaa01")  # 末引用释放 → 显式关闭＋出表
    assert registry.refcount("spaaaaaaaaaa01") == 0
    revived = await registry.acquire("spaaaaaaaaaa01")
    assert revived is not first  # 关闭后重建为新实例（旧实例已拆除）
    await registry.aclose()  # 全表清理（切账号语义）


async def test_acquire_rejects_without_model_provider(tmp_path: Path) -> None:
    """模型缺失显式拒绝（MEMORY_MODEL_REQUIRED），不装配关键词检索降级实例。"""
    registry = MemoryRegistry(tmp_path)
    with pytest.raises(ModelConfigUnavailable) as exc:
        await registry.acquire("spaaaaaaaaaa01")
    assert exc.value.code == MEMORY_MODEL_REQUIRED


async def test_mutation_lease_waits_for_refs_without_resolving_models(
    tmp_path: Path,
) -> None:
    """条目变更租约：不解析模型、不抛 ModelConfigUnavailable；等待引用释放并关闭实例。"""
    no_models = MemoryRegistry(tmp_path)
    space = "spaaaaaaaaaa01"
    async with no_models.mutation_lease(space) as lease:
        assert lease.root == tmp_path / "memory" / space / ".reme"
        lease.root.mkdir(parents=True, exist_ok=True)
        (lease.root / "probe.md").write_text("ok", encoding="utf-8")
    with pytest.raises(ModelConfigUnavailable):
        await no_models.acquire(space)

    registry = _registry(tmp_path)
    held = await registry.acquire(space)
    assert held is not None
    entered = asyncio.Event()

    async def hold_lease() -> None:
        async with registry.mutation_lease(space) as lease:
            entered.set()
            assert lease.space_id == space
            await asyncio.sleep(0.05)

    task = asyncio.create_task(hold_lease())
    await asyncio.sleep(0)
    assert await registry.acquire(space) is None  # 租约期间暂停装配
    await registry.release(space)
    await asyncio.wait_for(task, timeout=5)
    assert entered.is_set()
    revived = await registry.acquire(space)
    assert revived is not None
    await registry.aclose()


async def test_archived_and_deleted_spaces_write_gate(tmp_path: Path) -> None:
    """写入门禁（§8.7）：归档与回收站空间不装配、不写入。"""
    registry = _registry(tmp_path)
    assert await registry.acquire("spaaaaaaaaaa01", space_status="archived") is None
    assert await registry.acquire("spaaaaaaaaaa02", space_status="deleted") is None
    assert await registry.acquire("spaaaaaaaaaa03") is not None  # active 正常装配
    await registry.aclose()


async def test_exclusive_pauses_assembly_and_waits_for_refs(tmp_path: Path) -> None:
    """独占：整理期间暂停装配（acquire 返回 None）；引用释放后独占可用。"""
    registry = _registry(tmp_path)
    space = "spaaaaaaaaaa01"
    held = await registry.acquire(space)
    assert held is not None

    entered = asyncio.Event()

    async def hold_exclusive() -> None:
        async with registry.exclusive(space) as lease:
            assert lease.root == tmp_path / "memory" / space / ".reme"
            entered.set()
            await asyncio.sleep(0.05)

    task = asyncio.create_task(hold_exclusive())
    await asyncio.sleep(0)
    # 独占占位后等待既有引用排空：独占完成前装配暂停（返回 None）
    assert await registry.acquire(space) is None
    await registry.release(space)
    await asyncio.wait_for(task, timeout=5)
    assert entered.is_set()
    # 独占结束后恢复装配
    revived = await registry.acquire(space)
    assert revived is not None
    await registry.aclose()


async def test_cross_space_search_zero_hit(tmp_path: Path) -> None:
    """跨空间检索命中恒 0（负例必测）：A 写入、B 检索零命中；A 自检命中。"""
    registry = _registry(tmp_path)
    space_a, space_b = "spaaaaaaaaaa01", "spaaaaaaaaaa02"
    middleware_a = await registry.acquire(space_a)
    middleware_b = await registry.acquire(space_b)
    assert middleware_a is not None and middleware_b is not None

    # 目录级物理隔离：不同 space_id 落不同记忆根（§8.7 根目录行）
    root_a = tmp_path / "memory" / space_a / ".reme"
    root_b = tmp_path / "memory" / space_b / ".reme"
    assert Path(middleware_a._workspace_dir) == root_a  # noqa: SLF001
    assert Path(middleware_b._workspace_dir) == root_b
    assert root_a != root_b

    _write_card(middleware_a, "凤凰涅槃甲")
    try:
        assert await _search_hit(middleware_a, "凤凰涅槃甲")  # 本空间可命中
        assert not await _search_hit(middleware_b, "凤凰涅槃甲")  # 跨空间恒 0
    finally:
        await registry.aclose()


async def test_shared_directory_counter_example_crosses(tmp_path: Path) -> None:
    """红验反例：两实例共用同一 workspace_dir（官方默认目录形态）必串忆。

    证明「跨空间零命中」由目录隔离保证——若产品直用官方默认 ``.reme``
    （同一目录），A 的记忆在 B 中可检索（现状必串忆）。
    """
    shared = tmp_path / "shared-vault"
    middleware_a = ReMeMiddleware(workspace_dir=str(shared))
    middleware_b = ReMeMiddleware(workspace_dir=str(shared))
    _write_card(middleware_a, "共享目录串忆标记")
    assert await _search_hit(middleware_b, "共享目录串忆标记")  # 反例成立（串）
    await middleware_a.close()
    await middleware_b.close()


def test_resolve_memory_scope_maps_default_kind_to_shared_domain() -> None:
    """作用域解析：kind=default → default 共享域；kind=normal → 自身 space_id。"""
    assert MEMORY_DEFAULT_SCOPE == "default"
    assert resolve_memory_scope("spdefault001", "default") == MEMORY_DEFAULT_SCOPE
    assert resolve_memory_scope("spaaaaaaaaaa01", "normal") == "spaaaaaaaaaa01"


async def _search_text(middleware: ReMeMiddleware, query: str) -> str:
    (tool,) = await middleware.list_tools()
    result = await tool(query=query, limit=5)
    return _text_of(result)


async def test_default_domain_singleton_shared_and_isolated_from_custom_space(
    tmp_path: Path,
) -> None:
    """默认对话域：全部默认会话共享同一实例；与自定义空间互相检索零命中。"""
    registry = _registry(tmp_path)
    first = await registry.acquire(MEMORY_DEFAULT_SCOPE)
    second = await registry.acquire(MEMORY_DEFAULT_SCOPE)
    custom = await registry.acquire("spaaaaaaaaa2")
    assert first is not None and second is not None and custom is not None
    assert first is second  # 默认对话域单例共享同一实例（§8.7 单例行）
    assert first is not custom
    assert registry.refcount(MEMORY_DEFAULT_SCOPE) == 2
    assert Path(first._workspace_dir) == tmp_path / "memory" / "default" / ".reme"  # noqa: SLF001
    assert Path(custom._workspace_dir) == (  # noqa: SLF001
        tmp_path / "memory" / "spaaaaaaaaa2" / ".reme"
    )

    _write_card(first, "默认对话共享标记")
    _write_card(custom, "自定义空间专属标记")
    try:
        assert await _search_hit(first, "默认对话共享标记")
        assert await _search_hit(custom, "自定义空间专属标记")
        assert "默认对话共享标记" not in await _search_text(custom, "默认对话共享标记")
        assert "自定义空间专属标记" not in await _search_text(first, "自定义空间专属标记")
    finally:
        await registry.aclose()


def test_cleanup_directory_never_removes_default_domain(tmp_path: Path) -> None:
    """删除默认空间只清遗留 memory/<space_id>，保留 memory/default；清理拒绝保留标识。"""
    registry = _registry(tmp_path)
    default_root = tmp_path / "memory" / "default"
    (default_root / ".reme" / "digest" / "personal").mkdir(parents=True)
    (default_root / ".reme" / "digest" / "personal" / "card.md").write_text(
        "保留", encoding="utf-8"
    )
    legacy = tmp_path / "memory" / "spdefaultaaa2"
    (legacy / ".reme" / "digest" / "personal").mkdir(parents=True)
    (legacy / ".reme" / "digest" / "personal" / "old.md").write_text(
        "遗留", encoding="utf-8"
    )
    registry.cleanup_directory("spdefaultaaa2")
    assert not legacy.exists()
    assert (default_root / ".reme" / "digest" / "personal" / "card.md").is_file()
    with pytest.raises(ValueError):
        registry.cleanup_directory(MEMORY_DEFAULT_SCOPE)
    assert (default_root / ".reme" / "digest" / "personal" / "card.md").is_file()

    normal = tmp_path / "memory" / "spaaaaaaaaa2"
    (normal / ".reme").mkdir(parents=True)
    (normal / ".reme" / "card.md").write_text("普通", encoding="utf-8")
    registry.cleanup_directory("spaaaaaaaaa2")
    assert not normal.exists()


def test_cleanup_directory_rejects_malicious_space_id(tmp_path: Path) -> None:
    """守护（T17 P2-1 纵深防御）：恶意 space_id 抛 ValueError 且不删任何东西。"""
    registry = _registry(tmp_path)
    victim = tmp_path / "memory" / "spaaaaaaaaa2"
    victim.mkdir(parents=True)
    (victim / "card.md").write_text("保留", encoding="utf-8")
    outside = tmp_path / "escape-sentinel"
    outside.write_text("保留", encoding="utf-8")
    for malicious in (
        "../escape",
        "..",
        "a/b",
        "a\\b",
        "/absolute",
        "spaaaaaaaaa2/../../..",
        "",
        "spaaaaaaaaa2/",
    ):
        with pytest.raises(ValueError):
            registry.cleanup_directory(malicious)
    # 非法值零删除：预置空间记忆目录与外部哨兵文件原样保留
    assert (victim / "card.md").read_text(encoding="utf-8") == "保留"
    assert outside.read_text(encoding="utf-8") == "保留"
    # 合法短 ID 形状正常清理（守卫不误伤正常删除路径）
    registry.cleanup_directory("spaaaaaaaaa2")
    assert not victim.exists()
