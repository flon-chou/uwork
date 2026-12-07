"""官方骨架空跑（正式装配＋内核票据）：lifespan 启动、建档/建会话、SSE、重启恢复。"""

import asyncio
import threading
import time

import httpx
import uvicorn

from uwork_kernel.assembly.app import build_app
from uwork_kernel.platform.identity import sign_ticket

SECRET = b"skeleton-secret-0123456789abcdef"
ACCOUNT = "skeletonacct"  # T03：合法 base32 键（12 字符）；装配显式活跃账号


def start_server(app, port=0):
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="on")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    server.uwork_thread = thread  # T14：保留线程引用，停止以真实 join 完成为准
    thread.start()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline and not server.started:
        time.sleep(0.05)
    if not server.started:
        raise AssertionError("官方骨架服务 20s 内未启动")
    return server


def stop_server(server):
    server.should_exit = True
    server.uwork_thread.join(timeout=10)
    if server.uwork_thread.is_alive():
        raise AssertionError("10s 内未退出")



def get_port(server):
    return server.servers[0].sockets[0].getsockname()[1]


def client(base_url):
    headers = {
        "x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT),
        # 攻击面负例：明文 x-user-id 必须被中间件剥离（HAZARD-18）
        "x-user-id": "spoofed-attacker",
    }
    # trust_env=False：本机存在畸形代理环境变量（F-8）
    return httpx.AsyncClient(base_url=base_url, headers=headers, trust_env=False)


async def open_session(base_url):
    async with client(base_url) as c:
        agent = await c.post(
            "/agent/", json={"name": "skeleton-agent", "model": "dashscope/qwen-plus"}
        )
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["agent_id"]
        session = await c.post(
            "/sessions/", json={"name": "skeleton-session", "agent_id": agent_id}
        )
        assert session.status_code == 201, session.text
        session_id = session.json()["session_id"]
        stream = await c.send(
            c.build_request(
                "GET",
                f"/sessions/{session_id}/stream",
                params={"agent_id": agent_id},
            ),
            stream=True,
        )
        assert stream.status_code == 200
        assert stream.headers["content-type"].startswith("text/event-stream")
        await stream.aclose()
        return agent_id, session_id


async def verify_persistence(base_url, agent_id, session_id):
    async with client(base_url) as c:
        health = await c.get("/health")
        assert health.status_code == 200, health.text
        body = health.json()
        assert body["status"] == "ok"
        assert body["components"]["storage"] == "ok"
        listing = await c.get("/sessions/", params={"agent_id": agent_id})
        assert listing.status_code == 200, listing.text
        ids = [item["session"]["id"] for item in listing.json()["sessions"]]
        assert session_id in ids


def test_official_skeleton_lifecycle_and_restart(tmp_path, monkeypatch):
    data_root = tmp_path / "data"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))

    server1 = start_server(build_app(data_root, secret=SECRET, account_id=ACCOUNT))
    base1 = f"http://127.0.0.1:{get_port(server1)}"
    agent_id, session_id = asyncio.run(open_session(base1))
    stop_server(server1)

    server2 = start_server(build_app(data_root, secret=SECRET, account_id=ACCOUNT))
    base2 = f"http://127.0.0.1:{get_port(server2)}"
    asyncio.run(verify_persistence(base2, agent_id, session_id))
    stop_server(server2)
