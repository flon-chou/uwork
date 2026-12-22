"""日志安全渲染（§12.9）：只暴露异常类名与栈帧位置，不暴露 message。"""

from __future__ import annotations

import traceback
from pathlib import Path


def safe_error_name(exc: BaseException) -> str:
    return type(exc).__name__


def safe_stack_frames(exc: BaseException, limit: int = 8) -> str:
    frames = traceback.extract_tb(exc.__traceback__)[-limit:]
    return " ".join(
        f"{frame.name}@{Path(frame.filename).name}:{frame.lineno}" for frame in frames
    )
