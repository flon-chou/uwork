"""安全栈渲染判据（§12.9）：只暴露异常类名与栈帧位置，不暴露 message 与绝对路径。"""

from __future__ import annotations

from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames


def test_safe_stack_has_no_message_or_absolute_path() -> None:
    try:
        raise ValueError("用户正文 marker-secret")
    except ValueError as exc:
        error_name = safe_error_name(exc)
        text = safe_stack_frames(exc)
    assert "marker-secret" not in text
    assert "/Users/" not in text
    assert "test_safe_stack" in text
    assert error_name == "ValueError"
