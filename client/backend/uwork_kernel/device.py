"""设备身份登记（软件设计 §7.14；Task 5）。

``device.json`` 落数据根（§1.3；§1.4 所有者＝内核），登记设备 ID 与公钥指纹；
私钥仅存客户端 OS 钥匙串，永不入内核、不写数据根。主进程在登录会话建立后
完成云端注册（Ed25519 公钥＋SHA-256 DER 指纹），经票据鉴权 HTTP 通道把
device_id＋指纹交内核落盘；无 ``device.json`` 才注册（幂等，§7.14）。
"""

from __future__ import annotations

import json
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel import runtime_paths

DEVICE_FILE = "device.json"


class DeviceIdentity(BaseModel):
    device_id: str
    public_key_fingerprint: str
    registered_at: float | None = None


class RegisterPayload(BaseModel):
    device_id: str
    public_key_fingerprint: str


def device_json_path() -> Path:
    return runtime_paths.data_root() / DEVICE_FILE


def read_device_identity() -> DeviceIdentity | None:
    path = device_json_path()
    if not path.exists():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return DeviceIdentity(**data)
    except Exception:
        return None


def register_locally(device_id: str, public_key_fingerprint: str) -> DeviceIdentity:
    """幂等落盘：同设备回读；他设备冲突拒绝（删＝设备身份重建，§1.4 注销设备行）。"""
    existing = read_device_identity()
    if existing is not None:
        if existing.device_id == device_id:
            return existing
        raise ValueError("device.json 已登记其他设备身份（换机须先注销设备，§7.14）")
    identity = DeviceIdentity(
        device_id=device_id,
        public_key_fingerprint=public_key_fingerprint,
        registered_at=time.time(),
    )
    path = device_json_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(identity.model_dump_json(), encoding="utf-8")
    return identity


def build_device_router() -> APIRouter:
    """票据鉴权 HTTP 通道（/v1/device/**；identity.TicketMiddleware 强制）。"""

    router = APIRouter()

    @router.get("/v1/device/identity")
    def get_identity() -> dict[str, object]:
        identity = read_device_identity()
        if identity is None:
            raise HTTPException(status_code=404, detail="设备身份未登记")
        return identity.model_dump()

    @router.post("/v1/device/identity")
    def post_identity(payload: RegisterPayload) -> dict[str, object]:
        try:
            identity = register_locally(payload.device_id, payload.public_key_fingerprint)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return identity.model_dump()

    return router
