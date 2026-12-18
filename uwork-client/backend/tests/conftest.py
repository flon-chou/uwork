import pytest

from uwork_kernel.assembly.app import build_app


@pytest.fixture(autouse=True)
def _reset_inflight_claims():
    """用例间清空进程内在途所有权（派发成功保留交接权直至官方接手）。"""
    yield
    from uwork_kernel.turn import inflight

    with inflight._LOCK:
        inflight._CLAIMS.clear()
        inflight._PENDING_SINCE.clear()


@pytest.fixture
def official_app(tmp_path, monkeypatch):
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    # T03：装配须显式活跃账号（账号运行时形态；引导形态不开放官方业务面）
    return build_app(
        data_root, secret=b"x" * 32, server_url="http://127.0.0.1:1", account_id="qz4m2xk7ab3c"
    )
