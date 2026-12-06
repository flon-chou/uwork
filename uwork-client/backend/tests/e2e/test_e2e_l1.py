"""L1 前半链路（内核侧 E2E）：真起 server 与内核，代理全流程＋双红验。

GUARDRAIL-19：数据根全树无密码哈希外泄/凭证明文/票据密钥落盘。
HAZARD-18：无票据直调内核业务端点 401（链路级复验）。
"""

import base64
import os
import signal
import sqlite3
import subprocess
import time
from pathlib import Path

import httpx
import pytest

from tests.support.cloud_stack import reset_database, start_server, stop_server
from tests.support.paths import REPO

KERNEL_SECRET = b"l1-e2e-kernel-secret-0123456789ab"
SERVER_PORT = 18080
KERNEL_PORT = 18999
SERVER_DB = "uwork_e2e_l1"  # T01 隔离库：不复用 dev 库，可重置


def wait_http(url: str, timeout_s: int, headers: dict | None = None) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            if httpx.get(url, headers=headers, trust_env=False, timeout=2).status_code < 500:
                return
        except Exception:
            pass
        time.sleep(1)
    raise AssertionError(f"服务 {timeout_s}s 内未就绪：{url}")


@pytest.fixture(scope="session")
def stack(tmp_path_factory):
    root = tmp_path_factory.mktemp("l1-e2e")
    server_log = root / "server.log"
    reset_database(SERVER_DB)
    server = start_server(SERVER_DB, SERVER_PORT, server_log)

    data_root = root / "data-root"
    data_root.mkdir()
    env = dict(os.environ)
    env["UWORK_KERNEL_SECRET"] = base64.b64encode(KERNEL_SECRET).decode()
    env["UWORK_DATA_ROOT"] = str(data_root)
    env["UWORK_SERVER_URL"] = f"http://127.0.0.1:{SERVER_PORT}"
    kernel = subprocess.Popen(
        [
            "uv",
            "run",
            "--project",
            str(REPO / "uwork-client" / "backend"),
            "python",
            "-m",
            "uwork_kernel.assembly.app",
            "--port",
            str(KERNEL_PORT),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=env,
    )
    wait_http(f"http://127.0.0.1:{KERNEL_PORT}/health", 90, headers=auth_headers("healthchk"))

    yield {
        "server_log": server_log,
        "data_root": data_root,
        "kernel": f"http://127.0.0.1:{KERNEL_PORT}",
    }

    kernel.send_signal(signal.SIGTERM)
    stop_server(server)


def auth_headers(account_id: str) -> dict:
    import hashlib
    import hmac

    subject = base64.b64encode(account_id.encode()).decode()
    expiry = str(int(time.time()) + 300)
    signature = hmac.new(KERNEL_SECRET, f"{subject}.{expiry}".encode(), hashlib.sha256).hexdigest()
    return {"x-uwork-kernel-ticket": f"{subject}.{expiry}.{signature}"}


def mail_code(server_log: Path) -> str:
    import re

    for _ in range(20):
        text = server_log.read_text(encoding="utf-8", errors="ignore")
        matches = re.findall(r"您的验证码是 (\d{6})", text)
        if matches:
            return matches[-1]
        time.sleep(1)
    raise AssertionError("server 日志未出现验证码")


def reset_token(server_log: Path) -> str:
    import re

    for _ in range(20):
        text = server_log.read_text(encoding="utf-8", errors="ignore")
        matches = re.findall(r"重置密码（30 分钟内有效）：\s*\n?([A-Za-z0-9_-]{30,})", text)
        if matches:
            return matches[-1]
        time.sleep(1)
    raise AssertionError("server 日志未出现重置令牌")


def test_l1_first_half_via_kernel_proxy(stack, pytestconfig):
    server_log = stack["server_log"]
    data_root = stack["data_root"]
    base = stack["kernel"]
    email = f"l1-kernel-{int(time.time())}@example.com"
    password = "sun-lamp-harbor"
    new_password = "moon-river-north"

    # HAZARD-18 链路级复验：无票据直调业务端点 401
    naked = httpx.get(f"{base}/sessions/", trust_env=False)
    assert naked.status_code == 401

    # 1. 发码（免票据代理面）
    with httpx.Client(base_url=base, trust_env=False) as c:
        sent = c.post("/v1/auth/register/email/request-code", json={"email": email})
        assert sent.status_code == 200, sent.text
        code = mail_code(server_log)

        # 2. 注册
        registered = c.post(
            "/v1/auth/register/email",
            json={"email": email, "code": code, "password": password},
        )
        assert registered.status_code == 200, registered.text
        account = registered.json()
        account_id = account["account_id"]
        assert len(account_id) == 12

        # 账号目录与双库就位（登录成功回调）
        account_dir = data_root / "accounts" / account_id
        assert (account_dir / "platform.db").exists()
        with sqlite3.connect(account_dir / "platform.db") as conn:
            tables = {
                row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
            }
        assert "business_audit_outbox" in tables
        assert (data_root / "install.db").exists()

        # 3. 登录
        login = c.post("/v1/auth/login/email", json={"email": email, "password": password})
        assert login.status_code == 200
        refresh_old = login.json()["refresh_token"]

        # 4. refresh 轮换与复用检测
        rotated = c.post("/v1/auth/refresh", json={"refresh_token": refresh_old})
        assert rotated.status_code == 200
        refresh_new = rotated.json()["refresh_token"]
        reuse = c.post("/v1/auth/refresh", json={"refresh_token": refresh_old})
        assert reuse.status_code == 401

        # 5. 找回并确认
        reset = c.post("/v1/auth/password/reset", json={"email": email})
        assert reset.status_code == 202
        token = reset_token(server_log)
        confirmed = c.post(
            "/v1/auth/password/reset/confirm",
            json={"token": token, "new_password": new_password},
        )
        assert confirmed.status_code == 200

        # 6. 旧 refresh 全失效
        stale = c.post("/v1/auth/refresh", json={"refresh_token": refresh_new})
        assert stale.status_code == 401

        # 7. 新密码登录
        relogin = c.post("/v1/auth/login/email", json={"email": email, "password": new_password})
        assert relogin.status_code == 200


def test_guardrail_19_data_root_clean(stack):
    """GUARDRAIL-19 红验：数据根全树无密码哈希/凭证明文/票据密钥落盘。"""
    import re

    data_root: Path = stack["data_root"]
    secret_b64 = base64.b64encode(KERNEL_SECRET).decode()
    forbidden = [
        re.compile(rb"\$argon2id\$"),  # 密码哈希
        re.compile(rb"refresh_token"),  # 会话凭证字段名明文落盘
        re.compile(re.escape(secret_b64.encode())),  # 票据密钥 base64
        re.compile(re.escape(KERNEL_SECRET)),  # 票据密钥原始字节
    ]
    violations = []
    for path in data_root.rglob("*"):
        if not path.is_file():
            continue
        blob = path.read_bytes()
        for pattern in forbidden:
            if pattern.search(blob):
                violations.append(f"{path.relative_to(data_root)} 命中 {pattern.pattern!r}")
    assert violations == []
