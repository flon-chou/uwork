"""域产品错误基类（code＋message 形制共享面）。

阶段 5 瘦身轮（audit-kernel-budget-2026-11.md §4.3-4）：八域同构
``__init__(code, message)`` 错误类收敛为单一基类；实例面 ``.code``/
``.message``（＋可选 ``.extra`` 结构化附注）为端点层 detail 映射与测试
断言的共享面，域子类只声明 docstring 与码语义。
"""

from __future__ import annotations

from fastapi import HTTPException


class CodeMessageError(Exception):
    """code＋message（＋可选 extra）形制的域产品错误基类。"""

    def __init__(
        self, code: str, message: str, extra: dict[str, object] | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.extra = extra


def error_to_http(exc: CodeMessageError, status_by_code: dict[str, int]) -> HTTPException:
    """域错误→HTTPException（detail=code＋message＋extra 并入；未登记码 400）。"""
    detail: dict[str, object] = {"code": exc.code, "message": exc.message}
    if exc.extra:
        detail.update(exc.extra)
    return HTTPException(status_code=status_by_code.get(exc.code, 400), detail=detail)
