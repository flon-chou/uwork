"""设备身份本地登记、预检与结构化冲突错误（软件设计 §7.14）。"""

from __future__ import annotations

import json
import secrets
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel import runtime_paths

DEVICE_FILE = "device.json"


class AccountDeviceEntry(BaseModel):
    device_id: str
    registered_at: float | None = None


class DeviceRecord(BaseModel):
    public_key_fingerprint: str
    accounts: dict[str, AccountDeviceEntry] = {}


class RegisterPayload(BaseModel):
    account_id: str
    device_id: str
    public_key_fingerprint: str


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
        raise ValueError("device.json 已登记其他公钥指纹（设备密钥只初始化一次，§3.2）")
    existing = record.accounts.get(account_id)
    if existing is not None:
        if existing.device_id == device_id:
            return record
        raise ValueError("该账号已登记其他云端设备（换设备须先注销旧行，§7.14）")
    record.accounts[account_id] = AccountDeviceEntry(
        device_id=device_id, registered_at=time.time()
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(record.model_dump_json(indent=1), encoding="utf-8")
    tmp.replace(path)
    return record


def _conflict(exc: ValueError) -> HTTPException:
    text = str(exc)
    code = "LOCAL_DEVICE_IDENTITY_MISMATCH" if "指纹" in text else "LOCAL_DEVICE_ACCOUNT_CONFLICT"
    detail = {"code": code, "message": text, "trace_id": f"dev{secrets.token_hex(8)}"}
    return HTTPException(status_code=409, detail=detail)


def build_device_router() -> APIRouter:
    router = APIRouter()

    @router.get("/v1/device/identity")
    def get_identity(account_id: str) -> dict[str, object]:
        record = read_device_record()
        if record is None:
            raise HTTPException(status_code=404, detail="设备身份未登记")
        entry = record.accounts.get(account_id)
        return {
            "account_id": account_id,
            "public_key_fingerprint": record.public_key_fingerprint,
            "device_id": entry.device_id if entry else None,
            "registered": entry is not None,
        }

    @router.post("/v1/device/identity")
    def post_identity(payload: RegisterPayload) -> dict[str, object]:
        try:
            record = register_locally(
                payload.account_id, payload.device_id, payload.public_key_fingerprint
            )
        except ValueError as exc:
            raise _conflict(exc) from exc
        return {
            "account_id": payload.account_id,
            "public_key_fingerprint": record.public_key_fingerprint,
            "device_id": record.accounts[payload.account_id].device_id,
        }

    return router
