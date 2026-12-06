"""域产品错误基类与统一 HTTP 映射（code/message/extra）。"""

from __future__ import annotations

from fastapi import HTTPException

# 跨域共享错误码（§8.3/§8.6）：会话未绑定工作空间，空间域与轮次准入域同码拒绝。
SPACE_SESSION_UNBOUND = "SPACE_SESSION_UNBOUND"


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
