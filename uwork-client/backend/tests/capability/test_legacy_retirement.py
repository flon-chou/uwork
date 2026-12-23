"""旧能力导入整链退役判据（US-CLI-48；US-PLT-13/14；2026-12 基础设置补齐轮）。

退役范围（客户端向导/桥接/内核旧扫描与管理端旧定义导入）：

- 内核不再装配任何 /v1/capabilities/migration/ 旧路由；
- 旧实现模块（api/migration.py、capability/legacy_import.py）不存在；
- 安装来源枚举不再含 migration（不再写入 origin=migration 新记录）；
- 正常制品导入链保持可用（custom 导入/预览端点仍在内核装配中）。

反向保证：正常 zip/目录导入、第三方目录同步、专家创建、组织迁入与 Flyway 结构升级
不属于本轮退役范围，本测试只断言上述旧链不存在、正常链仍在。
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

from uwork_kernel.assembly.app import build_app
from uwork_kernel.installer.core import ORIGINS

SECRET = b"retirement-secret-0123456789abcdef"
ACCOUNT = "retireacct23"


def _route_paths(app) -> set[str]:
    """收集装配后全部路由路径。

    FastAPI 4.x 的 include_router 为惰性展开：app.routes 里是 _IncludedRouter 占位，
    真实路径在 original_router.routes 中，故两层都要展开。
    """
    paths: set[str] = set()

    def collect(routes) -> None:
        for route in routes:
            path = getattr(route, "path", None)
            if isinstance(path, str):
                paths.add(path)
            original = getattr(route, "original_router", None)
            if original is not None:
                collect(getattr(original, "routes", []))

    collect(app.routes)
    return paths


def test_legacy_implementation_modules_absent() -> None:
    """旧实现模块已删除：模块路径不可导入（不可用即不存在，而非空实现）。"""
    for module_name in (
        "uwork_kernel.api.migration",
        "uwork_kernel.capability.legacy_import",
    ):
        assert importlib.util.find_spec(module_name) is None, (
            f"旧能力导入模块仍在：{module_name}"
        )


def test_install_origin_no_longer_accepts_migration() -> None:
    """安装来源枚举不再接受 migration（新记录不得再写该来源）。"""
    assert "migration" not in ORIGINS
    assert ORIGINS == frozenset(
        {"marketplace", "organization", "custom", "plugin_component"}
    )


def test_assembly_has_no_legacy_migration_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """真实内核装配后无旧扫描/导入路由，且正常 custom 导入链仍在。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(tmp_path / "data-root", secret=SECRET, account_id=ACCOUNT)
    paths = _route_paths(app)

    legacy_paths = {p for p in paths if "migration" in p}
    assert legacy_paths == set(), f"内核仍装配旧迁移路由：{sorted(legacy_paths)}"

    # 正常制品导入链保持可用（US-CLI-40 回归）
    assert any(p.startswith("/v1/capabilities/custom") for p in paths), (
        f"正常自定义能力导入端点缺失：{sorted(paths)}"
    )
    assert "/v1/capabilities/install" in paths, (
        f"正常能力安装端点缺失：{sorted(paths)}"
    )
