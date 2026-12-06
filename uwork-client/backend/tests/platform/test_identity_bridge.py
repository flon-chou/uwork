"""内核身份桥判据（P-6、HAZARD-18、OFFICIAL-01；Task 10）。"""

import asyncio
import base64
import sqlite3
import threading
import time

import httpx
import pytest
import uvicorn

from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket, verify_ticket

SECRET = b"identity-bridge-secret-0123456789ab"


@pytest.fixture
def data_root(tmp_path, monkeypatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


BRIDGE_ACCOUNT = "qz4m2xk7ab3c"  # T03：装配须显式活跃账号（合法 base32 键）


def make_app(data_root, transport=None):
    return build_app(
        data_root,
        secret=SECRET,
        server_url="http://127.0.0.1:1",
        proxy_transport=transport,
        account_id=BRIDGE_ACCOUNT,
    )


def start_server(app):
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=0, log_level="error", lifespan="on")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    server.uwork_thread = thread  # T14：停止以真实 join 完成为准
    thread.start()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and not server.started:
        time.sleep(0.05)
    if not server.started:
        raise AssertionError("内核服务 20s 内未启动")
    port = server.servers[0].sockets[0].getsockname()[1]
    return f"http://127.0.0.1:{port}", server


def stop_server(server):
    server.should_exit = True
    server.uwork_thread.join(timeout=10)
    if server.uwork_thread.is_alive():
        raise AssertionError("内核服务 10s 内未退出")


def client(base_url, headers=None):
    return httpx.AsyncClient(base_url=base_url, headers=headers or {}, trust_env=False)


def test_ticket_sign_verify_roundtrip():
    ticket = sign_ticket(SECRET, "qz4m2xk7ab3c", ttl_seconds=60)
    assert verify_ticket(SECRET, ticket) == "qz4m2xk7ab3c"


def test_expired_ticket_rejected():
    assert verify_ticket(SECRET, sign_ticket(SECRET, "qz4m2xk7ab3c", ttl_seconds=-10)) is None


def test_forged_ticket_rejected_with_wrong_secret():
    assert verify_ticket(SECRET, sign_ticket(b"other-secret", "qz4m2xk7ab3c")) is None


def test_tampered_payload_rejected():
    ticket = sign_ticket(SECRET, "qz4m2xk7ab3c")
    subject, expiry, signature = ticket.split(".")
    other = base64.b64encode(b"evil-account0").decode()
    assert verify_ticket(SECRET, f"{other}.{expiry}.{signature}") is None


def test_health_requires_ticket(data_root):
    base, server = start_server(make_app(data_root))
    try:
        async def scenario():
            async with client(base) as c:
                response = await c.get("/health")
                assert response.status_code == 401
                assert "缺少有效内核票据" in response.json()["detail"]

        asyncio.run(scenario())
    finally:
        stop_server(server)


def test_forged_and_plaintext_headers_rejected(data_root):
    base, server = start_server(make_app(data_root))
    try:
        async def scenario():
            async with client(base) as c:
                forged = await c.get(
                    "/health", headers={"x-uwork-kernel-ticket": "not.a.realticket"}
                )
                assert forged.status_code == 401
                spoofed = await c.get(
                    "/sessions/", headers={"x-user-id": "spoofed-attacker"}
                )
                assert spoofed.status_code == 401

        asyncio.run(scenario())
    finally:
        stop_server(server)


def test_valid_ticket_passes_and_plaintext_id_stripped(data_root):
    base, server = start_server(make_app(data_root))
    try:
        async def scenario():
            headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, "qz4m2xk7ab3c")}
            async with client(base) as c:
                assert (await c.get("/health", headers=headers)).status_code == 200
                # 明文 x-user-id 与票据并存：剥离明文、以票据身份放行
                spoofed = dict(headers, **{"x-user-id": "spoofed-attacker"})
                assert (await c.get("/health", headers=spoofed)).status_code == 200

        asyncio.run(scenario())
    finally:
        stop_server(server)


def capture_transport(captured):
    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(
            {
                "method": request.method,
                "url": str(request.url),
                "body": request.content.decode("utf-8"),
            }
        )
        if request.url.path.endswith("/register/email") or request.url.path.endswith(
            "/login/email"
        ):
            return httpx.Response(
                200,
                json={"account_id": "qz4m2xk7ab3c", "access_token": "t", "refresh_token": "r"},
            )
        if request.url.path.endswith("/auth-config"):
            return httpx.Response(200, json={"version": 0})
        return httpx.Response(
            400, json={"title": "Bad Request", "status": 400, "code": "WEAK_PASSWORD"}
        )

    return httpx.MockTransport(handler)


def test_proxy_forwarding_passthrough_and_account_ready(data_root):
    captured = []
    base, server = start_server(make_app(data_root, transport=capture_transport(captured)))
    try:
        async def scenario():
            async with client(base) as c:
                registered = await c.post(
                    "/v1/auth/register/email",
                    json={"email": "user@example.com", "code": "123456", "password": "x"},
                )
                assert registered.status_code == 200
                assert registered.json()["account_id"] == "qz4m2xk7ab3c"
                assert captured[0]["method"] == "POST"
                assert captured[0]["url"].startswith(
                    "http://127.0.0.1:1/api/v1/auth/register/email"
                )
                assert "user@example.com" in captured[0]["body"]
                # RFC 9457 错误体透传
                failed = await c.post("/v1/auth/password/reset", json={"email": "x@example.com"})
                assert failed.status_code == 400
                assert failed.json()["code"] == "WEAK_PASSWORD"
                # 免票据路径（代理面）
                assert (await c.get("/v1/public/auth-config")).status_code == 200
                # 登录成功回调：账号目录与双库就位
                assert (await c.post("/v1/auth/login/email", json={})).status_code == 200
                account_dir = data_root / "accounts" / "qz4m2xk7ab3c"
                assert (account_dir / "platform.db").exists()
                with sqlite3.connect(account_dir / "platform.db") as conn:
                    tables = {
                        row[0]
                        for row in conn.execute(
                            "SELECT name FROM sqlite_master WHERE type='table'"
                        )
                    }
                assert "business_audit_outbox" in tables
                assert (data_root / "install.db").exists()

        asyncio.run(scenario())
    finally:
        stop_server(server)


def test_official_business_endpoints_require_ticket(data_root):
    base, server = start_server(make_app(data_root))
    try:
        async def scenario():
            async with client(base) as c:
                sessions = await c.get("/sessions/")
                assert sessions.status_code == 401
                agents = await c.post("/agent/", json={"name": "x"})
                assert agents.status_code == 401

        asyncio.run(scenario())
    finally:
        stop_server(server)
