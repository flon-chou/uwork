import pytest

from uwork_kernel.app import build_app


@pytest.fixture
def official_app(tmp_path):
    data_root = tmp_path / "data"
    data_root.mkdir()
    return build_app(data_root, secret=b"x" * 32, server_url="http://127.0.0.1:1")
