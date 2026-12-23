import json
from pathlib import Path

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


@pytest.fixture(autouse=True)
def _hermetic_default_base(tmp_path, monkeypatch):
    """设备默认任务目录隔离在 tmp（US-CLI-201；§11.18.5）。

    内核只读设备设置里的 ``storage.default_base_path``；用例若未自带该文件，
    此处按真实读取路径补写一份指向 tmp 的设置，避免测试把新任务建到真实
    文档目录。已自带设置文件的用例（如 ``tests/space``）不受影响。
    """
    from uwork_kernel.space import default_directory

    original_read = default_directory.read_configured_base_path

    def read_with_hermetic_default(data_root: Path) -> Path | None:
        settings_file = data_root / "settings.device.json"
        if not settings_file.exists():
            # 默认目录放在数据根的**同级**（不得位于数据根内：§11.18.5 红线）
            default_base = data_root.parent / f"{data_root.name}-default-base"
            default_base.mkdir(parents=True, exist_ok=True)
            data_root.mkdir(parents=True, exist_ok=True)
            settings_file.write_text(
                json.dumps(
                    {
                        "schema_version": 2,
                        "appearance": {"selection": "system", "font_size": "standard"},
                        "storage": {"default_base_path": str(default_base)},
                    }
                ),
                encoding="utf-8",
            )
        return original_read(data_root)

    monkeypatch.setattr(
        default_directory, "read_configured_base_path", read_with_hermetic_default
    )


@pytest.fixture
def official_app(tmp_path, monkeypatch):
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    # T03：装配须显式活跃账号（账号运行时形态；引导形态不开放官方业务面）
    return build_app(
        data_root, secret=b"x" * 32, server_url="http://127.0.0.1:1", account_id="qz4m2xk7ab3c"
    )
