"""设备身份本地端点（软件设计 §7.14）。"""

from __future__ import annotations

import secrets

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from uwork_kernel.platform.device import (
    DeviceConflictError,
    read_device_record,
    register_locally,
)


class RegisterPayload(BaseModel):
    account_id: str
    device_id: str
    public_key_fingerprint: str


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
        except DeviceConflictError as exc:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": exc.code,
                    "message": exc.message,
                    "trace_id": f"dev{secrets.token_hex(8)}",
                },
            ) from exc
        return {
            "account_id": payload.account_id,
            "public_key_fingerprint": record.public_key_fingerprint,
            "device_id": record.accounts[payload.account_id].device_id,
        }

    return router
