"""设备身份登记（软件设计 §7.14；T03 单账号运行时）。

``device.json`` 落数据根（§1.3；§1.4 所有者＝内核），内容为设备级共享：
公钥指纹＋**按账号索引的云端设备登记映射**（§3.2 底座整改计划）——
``{"public_key_fingerprint": <hex>, "accounts": {"<account_id>": {"device_id": ...}}}``。
私钥仅存客户端 OS 钥匙串，永不入内核、不写数据根；主进程在登录会话建立后
完成云端幂等登记（Ed25519 公钥＋SHA-256 DER 指纹；唯一键 (account_id, fingerprint)，
吊销不复活），经票据鉴权 HTTP 通道把 device_id＋指纹交内核落盘。
"""

from __future__ import annotations

import json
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
        data = json.loads(path.read_text(encoding="utf-8"))
        return DeviceRecord(**data)
    except Exception:
        return None


def register_locally(
    account_id: str, device_id: str, public_key_fingerprint: str
) -> DeviceRecord:
    """幂等落盘：同账号同设备回读；同账号他设备冲突拒绝（设备身份重建须先注销，§7.14）。"""
    path = device_json_path()
    record = read_device_record() or DeviceRecord(public_key_fingerprint=public_key_fingerprint)
    if record.public_key_fingerprint != public_key_fingerprint:
        raise ValueError(
            "device.json 已登记其他公钥指纹（设备密钥只初始化一次，§3.2）"
        )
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
    tmp.replace(path)  # 原子替换：半文件不复用（§3.6 形态）
    return record


def build_device_router() -> APIRouter:
    """票据鉴权 HTTP 通道（/v1/device/**；账号运行时由 TicketMiddleware 绑定主体账号）。"""

    router = APIRouter()

    @router.get("/v1/device/identity")
    def get_identity(account_id: str) -> dict[str, object]:
        record = read_device_record()
        if record is None or account_id not in record.accounts:
            raise HTTPException(status_code=404, detail="设备身份未登记")
        return {
            "account_id": account_id,
            "public_key_fingerprint": record.public_key_fingerprint,
            "device_id": record.accounts[account_id].device_id,
        }

    @router.post("/v1/device/identity")
    def post_identity(payload: RegisterPayload) -> dict[str, object]:
        try:
            record = register_locally(
                payload.account_id, payload.device_id, payload.public_key_fingerprint
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return {
            "account_id": payload.account_id,
            "public_key_fingerprint": record.public_key_fingerprint,
            "device_id": record.accounts[payload.account_id].device_id,
        }

    return router
