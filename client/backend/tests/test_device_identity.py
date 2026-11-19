"""设备身份判据（§7.14；Task 5）：device.json 幂等登记、票据通道保护、代理转发。"""

import asyncio
import json

import httpx
import pytest

from uwork_kernel.app import build_app
from uwork_kernel.device import device_json_path, read_device_identity, register_locally
from uwork_kernel.identity import sign_ticket

SECRET = b"device-identity-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"


@pytest.fixture
def data_root(tmp_path, monkeypatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def make_app(data_root, transport=None):
    return build_app(
        data_root, secret=SECRET, server_url="http://127.0.0.1:1", proxy_transport=transport
    )


def test_register_locally_idempotent(data_root):
    first = register_locally("dev000000001", "ab" * 32)
    assert first.device_id == "dev000000001"
    again = register_locally("dev000000001", "ab" * 32)
    assert again == first
    with pytest.raises(ValueError):
        register_locally("dev000000002", "cd" * 32)
    stored = json.loads(device_json_path().read_text(encoding="utf-8"))
    assert stored["device_id"] == "dev000000001"
    assert stored["public_key_fingerprint"] == "ab" * 32


def test_read_identity_missing_returns_none(data_root):
    assert read_device_identity() is None


def test_identity_endpoints_require_ticket(data_root):
    transport = httpx.ASGITransport(app=make_app(data_root))

    async def scenario():
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", trust_env=False
        ) as c:
            assert (await c.get("/v1/device/identity")).status_code == 401
            assert (await c.post("/v1/device/identity", json={})).status_code == 401

    asyncio.run(scenario())


def test_identity_endpoints_roundtrip_with_ticket(data_root):
    transport = httpx.ASGITransport(app=make_app(data_root))
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", trust_env=False
        ) as c:
            missing = await c.get("/v1/device/identity", headers=headers)
            assert missing.status_code == 404
            payload = {"device_id": "dev000000003", "public_key_fingerprint": "ef" * 32}
            created = await c.post("/v1/device/identity", json=payload, headers=headers)
            assert created.status_code == 200
            assert created.json()["device_id"] == "dev000000003"
            replay = await c.post("/v1/device/identity", json=payload, headers=headers)
            assert replay.status_code == 200
            conflict = await c.post(
                "/v1/device/identity",
                json={"device_id": "dev000000004", "public_key_fingerprint": "ef" * 32},
                headers=headers,
            )
            assert conflict.status_code == 409
            readback = await c.get("/v1/device/identity", headers=headers)
            assert readback.status_code == 200
            assert readback.json()["device_id"] == "dev000000003"

    asyncio.run(scenario())


def test_devices_proxy_forwards_authorization(data_root):
    captured = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(
            {
                "method": request.method,
                "url": str(request.url),
                "authorization": request.headers.get("authorization"),
                "body": json.loads(request.content.decode("utf-8")),
            }
        )
        return httpx.Response(200, json={"device_id": "dev000000009", "status": "active"})

    transport = httpx.ASGITransport(app=make_app(data_root, httpx.MockTransport(handler)))

    async def scenario():
        headers = {
            "x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT),
            "authorization": "Bearer test-access-token",
        }
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", trust_env=False
        ) as c:
            response = await c.post(
                "/v1/devices",
                json={"name": "dev", "platform": "darwin"},
                headers=headers,
            )
            assert response.status_code == 200
            assert response.json()["device_id"] == "dev000000009"
        assert captured[0]["url"] == "http://127.0.0.1:1/api/v1/devices"
        assert captured[0]["authorization"] == "Bearer test-access-token"
        assert captured[0]["body"]["name"] == "dev"

    asyncio.run(scenario())
