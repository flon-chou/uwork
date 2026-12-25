"""设备身份判据（§7.14；T03 单账号运行时）：device.json 按账号映射、票据通道保护、
账号运行时票据绑定主体、引导运行时不开放官方业务面（§3.2）。"""

import asyncio
import json

import httpx
import pytest

from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.device import (
    device_json_path,
    read_device_record,
    register_locally,
)
from uwork_kernel.platform.identity import sign_ticket

SECRET = b"device-identity-secret-0123456789ab"
ACCOUNT = "qz4m2xk7ab3c"
OTHER = "rj5n3yl8cd4e"


@pytest.fixture
def data_root(tmp_path, monkeypatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def make_app(data_root, transport=None, account_id=None):
    return build_app(
        data_root,
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        proxy_transport=transport,
        account_id=account_id,
    )


def test_register_locally_idempotent_per_account(data_root):
    first = register_locally(ACCOUNT, "dev000000001", "ab" * 32)
    assert first.accounts[ACCOUNT].device_id == "dev000000001"
    again = register_locally(ACCOUNT, "dev000000001", "ab" * 32)
    assert again == first
    # 同指纹他账号：映射追加（设备级共享，账号索引）
    register_locally(OTHER, "dev000000002", "ab" * 32)
    # 他设备冲突拒绝（同账号）；指纹不同拒绝（密钥只初始化一次）
    with pytest.raises(ValueError):
        register_locally(ACCOUNT, "dev000000003", "ab" * 32)
    with pytest.raises(ValueError):
        register_locally(OTHER, "dev000000004", "cd" * 32)
    stored = json.loads(device_json_path().read_text(encoding="utf-8"))
    assert stored["public_key_fingerprint"] == "ab" * 32
    assert stored["accounts"][ACCOUNT]["device_id"] == "dev000000001"
    assert stored["accounts"][OTHER]["device_id"] == "dev000000002"


def test_register_locally_atomic_write(data_root):
    register_locally(ACCOUNT, "dev000000001", "ab" * 32)
    # 半文件不复用：同目录 tmp 原子替换，不存在 .tmp 残留
    assert not device_json_path().with_suffix(".json.tmp").exists()
    assert read_device_record() is not None


def test_read_record_missing_returns_none(data_root):
    assert read_device_record() is None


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
            missing = await c.get(
                "/v1/device/identity", params={"account_id": ACCOUNT}, headers=headers
            )
            assert missing.status_code == 404
            payload = {
                "account_id": ACCOUNT,
                "device_id": "dev000000003",
                "public_key_fingerprint": "ef" * 32,
            }
            created = await c.post("/v1/device/identity", json=payload, headers=headers)
            assert created.status_code == 200
            assert created.json()["device_id"] == "dev000000003"
            replay = await c.post("/v1/device/identity", json=payload, headers=headers)
            assert replay.status_code == 200
            conflict = await c.post(
                "/v1/device/identity",
                json={
                    "account_id": ACCOUNT,
                    "device_id": "dev000000004",
                    "public_key_fingerprint": "ef" * 32,
                },
                headers=headers,
            )
            assert conflict.status_code == 409
            assert conflict.json()["detail"]["code"] == "LOCAL_DEVICE_ACCOUNT_CONFLICT"
            assert conflict.json()["detail"]["trace_id"].startswith("dev")
            readback = await c.get(
                "/v1/device/identity", params={"account_id": ACCOUNT}, headers=headers
            )
            assert readback.status_code == 200
            assert readback.json()["device_id"] == "dev000000003"

    asyncio.run(scenario())


def test_preflight_returns_global_fingerprint_for_unmapped_account(data_root):
    register_locally(OTHER, "dev000000002", "ab" * 32)
    app = make_app(data_root)
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
            return await client.get(
                "/v1/device/identity", params={"account_id": ACCOUNT}, headers=headers
            )

    response = asyncio.run(scenario())
    assert response.status_code == 200
    assert response.json()["registered"] is False
    assert response.json()["device_id"] is None
    assert response.json()["public_key_fingerprint"] == "ab" * 32


def test_identity_fingerprint_conflict_has_structured_code_and_trace(data_root):
    register_locally(ACCOUNT, "dev000000001", "ab" * 32)
    app = make_app(data_root)
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
            return await client.post(
                "/v1/device/identity",
                headers=headers,
                json={
                    "account_id": ACCOUNT,
                    "device_id": "dev000000003",
                    "public_key_fingerprint": "cd" * 32,
                },
            )

    response = asyncio.run(scenario())
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "LOCAL_DEVICE_IDENTITY_MISMATCH"
    assert response.json()["detail"]["trace_id"].startswith("dev")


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


# ---- T03 单账号运行时（§3.2）：负例红验 ----


def test_account_runtime_binds_engine_db_and_rejects_other_account_ticket(data_root):
    """桌面-1/桌面-3 判据：账号运行时 engine.db 落账号根、共享根无 engine.db、
    他账号票据对官方业务面与设备面均 401。"""
    app = make_app(data_root, account_id=ACCOUNT)
    engine = data_root / "accounts" / ACCOUNT / "engine.db"
    transport = httpx.ASGITransport(app=app)

    async def scenario():
        async with app.router.lifespan_context(app):
            assert engine.exists(), "账号运行时应按账号根装配官方 storage"
            assert not (data_root / "engine.db").exists(), "共享根不得出现 engine.db"
            async with httpx.AsyncClient(
                transport=transport, base_url="http://t", trust_env=False
            ) as c:
                ok = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
                other = {"x-uwork-kernel-ticket": sign_ticket(SECRET, OTHER)}
                # 官方业务面：本账号可过，他账号 401
                assert (await c.get("/health", headers=ok)).status_code == 200
                assert (await c.get("/health", headers=other)).status_code == 401
                assert (
                    await c.get("/sessions/", params={"agent_id": "x"}, headers=other)
                ).status_code == 401
                # 设备透传面同样绑定主体账号
                assert (
                    await c.get(
                        "/v1/device/identity",
                        params={"account_id": ACCOUNT},
                        headers=other,
                    )
                ).status_code == 401

    asyncio.run(scenario())


def test_bootstrap_runtime_blocks_official_surface(data_root):
    """引导运行时：只运行认证引导代理（/v1/auth、/v1/public、设备透传）；
    官方业务执行面一律 401，即使持合法票据（§3.2）。"""
    app = make_app(data_root, account_id=None)
    transport = httpx.ASGITransport(app=app)

    async def scenario():
        async with app.router.lifespan_context(app):
            assert not (data_root / "engine.db").exists(), "引导运行时不创建共享官方库"
            assert (data_root / "bootstrap" / "engine.db").exists()
            async with httpx.AsyncClient(
                transport=transport, base_url="http://t", trust_env=False
            ) as c:
                ticket = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}
                # 官方业务执行面：合法票据也拒绝（不开放，§3.2）；/health 探针可用
                assert (await c.get("/health", headers=ticket)).status_code == 200
                assert (await c.get("/agent/", headers=ticket)).status_code == 401
                # 认证引导面免票据可用（502=上游不可达的确定性透传，非 401 拦截；
                # audit 观察-3：定值断言替代 != 401 宽松形态）
                blocked = await c.post(
                    "/v1/auth/login/email", json={"email": "a@b.c", "password": "x"}
                )
                assert blocked.status_code == 502
                # 设备通道票据可用（负例 404=未登记，非 401）
                probe = await c.get(
                    "/v1/device/identity",
                    params={"account_id": ACCOUNT},
                    headers=ticket,
                )
                assert probe.status_code == 404

    asyncio.run(scenario())


def test_environment_endpoint_requires_ticket(data_root):
    transport = httpx.ASGITransport(app=make_app(data_root))

    async def scenario():
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", trust_env=False
        ) as c:
            missing = await c.put(
                "/v1/device/environment", json={"timezone": "Asia/Shanghai"}
            )
            assert missing.status_code == 401

    asyncio.run(scenario())


def test_environment_push_accepts_iana_and_rejects_unknown(data_root):
    transport = httpx.ASGITransport(app=make_app(data_root))
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        async with httpx.AsyncClient(
            transport=transport, base_url="http://t", trust_env=False
        ) as c:
            accepted = await c.put(
                "/v1/device/environment", json={"timezone": "Asia/Shanghai"}, headers=headers
            )
            assert accepted.status_code == 200
            assert accepted.json() == {"timezone": "Asia/Shanghai"}
            rejected = await c.put(
                "/v1/device/environment", json={"timezone": "Mars/Phobos"}, headers=headers
            )
            assert rejected.status_code == 422
            assert rejected.json()["detail"]["code"] == "KERNEL_ENVIRONMENT_INVALID"
            empty = await c.put(
                "/v1/device/environment", json={"timezone": ""}, headers=headers
            )
            assert empty.status_code == 422

    asyncio.run(scenario())
