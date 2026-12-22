"""安全 ID 形态判据（§12.3.2）：trace_id 与账号键唯一形态。"""

from __future__ import annotations

import pytest

from uwork_kernel.platform.safe_ids import (
    is_account_key,
    is_trace_id,
    new_trace_id,
    require_account_key,
)


def test_safe_ids() -> None:
    assert is_trace_id("tra2bcdefghj")
    assert not is_trace_id("bad")
    assert is_account_key("qz4m2xk7ab3c")
    assert not is_account_key("account-a")
    assert require_account_key(None) == "bootstrap"
    assert require_account_key("qz4m2xk7ab3c") == "qz4m2xk7ab3c"


def test_require_account_key_rejects_invalid() -> None:
    with pytest.raises(ValueError):
        require_account_key("account-a")


def test_new_trace_id_matches_registered_shape() -> None:
    assert is_trace_id(new_trace_id())
