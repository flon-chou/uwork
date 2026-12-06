"""设备身份本地登记与预检（软件设计 §7.14）。"""

from __future__ import annotations

import json
import time
from pathlib import Path

from pydantic import BaseModel

from uwork_kernel.platform import runtime_paths

DEVICE_FILE = "device.json"
LOCAL_DEVICE_IDENTITY_MISMATCH = "LOCAL_DEVICE_IDENTITY_MISMATCH"
LOCAL_DEVICE_ACCOUNT_CONFLICT = "LOCAL_DEVICE_ACCOUNT_CONFLICT"


class DeviceConflictError(ValueError):
    """设备登记冲突；``code`` 为已登记错误码（§7.14）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class AccountDeviceEntry(BaseModel):
    device_id: str
    registered_at: float | None = None


class DeviceRecord(BaseModel):
    public_key_fingerprint: str
    accounts: dict[str, AccountDeviceEntry] = {}


def device_json_path() -> Path:
    return runtime_paths.data_root() / DEVICE_FILE


def read_device_record() -> DeviceRecord | None:
    path = device_json_path()
    if not path.exists():
        return None
    try:
        return DeviceRecord(**json.loads(path.read_text(encoding="utf-8")))
    except Exception:
        return None


def register_locally(
    account_id: str, device_id: str, public_key_fingerprint: str
) -> DeviceRecord:
    path = device_json_path()
    record = read_device_record() or DeviceRecord(public_key_fingerprint=public_key_fingerprint)
    if record.public_key_fingerprint != public_key_fingerprint:
        raise DeviceConflictError(
            LOCAL_DEVICE_IDENTITY_MISMATCH,
            "device.json 已登记其他公钥指纹（设备密钥只初始化一次，§3.2）",
        )
    existing = record.accounts.get(account_id)
    if existing is not None:
        if existing.device_id == device_id:
            return record
        raise DeviceConflictError(
            LOCAL_DEVICE_ACCOUNT_CONFLICT,
            "该账号已登记其他云端设备（换设备须先注销旧行，§7.14）",
        )
    record.accounts[account_id] = AccountDeviceEntry(
        device_id=device_id, registered_at=time.time()
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(record.model_dump_json(indent=1), encoding="utf-8")
    tmp.replace(path)
    return record
