# 阶段 0：工程底座 任务级实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立可验证的 monorepo 骨架与本机护栏，消化「官方骨架桌面可用性」这一最大前置风险（ADR-003 实现前条件），不交付产品功能。

**Architecture:** 四资产 monorepo（uwork-client/backend/ uwork-client/frontend/ uwork-server/ uwork-console/；uwork-console 仅目录登记）；内核基于 `agentscope==2.0.12` 官方 `create_app` 空跑；护栏全部落仓库脚本＋git 提交钩子（ADR-022：接口直接对接，不建契约管线）。

**Tech Stack:** Python 3.12 + uv 0.12（kernel）；Electron + electron-vite + TypeScript strict（client 最小壳）；Java 25（本机 JDK 26 按 release 25 编译）+ Spring Boot 4.1 + Maven 3.9（cloud 最小工程）；python3 + rg（护栏脚本）。

**Spec:** [implementation-plan-2026-11.md](implementation-plan-2026-11.md) 阶段 0；[architecture.md](../design/architecture.md) §8/§13；[software-design/](../design/software-design/README.md) 目录与表登记（阶段 1 才落地，本阶段不建）。

## 实测事实（2026-11-18 探针环境实证，执行者可直接依赖）

| # | 事实 | 影响 |
|---|---|---|
| F-1 | `agentscope==2.0.12` 为 extras 分包；内核所需组合=`agentscope[service,storage-sql,vdb-qdrant,memory-reme,rag,tools]==2.0.12`，且须显式加 `aiosqlite`（异步 SQLite 驱动仅在官方 dev extra） | kernel 依赖声明按此写死 |
| F-2 | `create_app(storage, message_bus, workspace_manager, ...)` 三个必填位置参数；`LocalWorkspaceManager(basedir, isolation, default_mcps, skill_paths, ttl)` | 空跑装配三件套 |
| F-3 | 绝对路径 SQLite URL 需四斜杠：`f"sqlite+aiosqlite:///{db}"`（db 为绝对 Path）拼接后即 `sqlite+aiosqlite:////abs/...`；少一档 SQLAlchemy 按相对路径解析，报 `unable to open database file` | conftest 与空跑载体写法 |
| F-4 | 业务路由依赖 lifespan 注入 `app.state.resource_access_service`；纯 ASGITransport 假拉起必假红 | 空跑必须真实 uvicorn + `lifespan="on"` |
| F-5 | 全部业务端点要求 `x-user-id` 请求头；`POST /agent/`（body `{"name","model"}`）→ `agent_id`；`POST /sessions/`（body `{"name","agent_id"}`，路径带尾斜杠）→ `session_id`；`GET /sessions/?agent_id=` 列表 | 空跑与冒烟的调用序列 |
| F-6 | `GET /health`（带头）→ 200 `{"status":"ok","version":"2.0.12","components":{"storage":"ok",...}}` | Electron 冒烟就绪判据 |
| F-7 | 同一数据根重启（新进程）后会话仍在（SQLite 跨进程持久化实测通过）；SSE 端点 `GET /sessions/{id}/stream` 返回 `text/event-stream` | 重启恢复判据可自动化 |
| F-8 | 本机环境存在畸形代理变量（httpx 初始化报 `Invalid port ':1]'`）；测试内 httpx 一律 `trust_env=False` | 测试代码约定 |
| F-9 | 公开符号→模块映射见 Task 3 表（全部实测）；`ChatModel` 实为 `ChatModelBase`；`SchedulerManager`/`get_model`/`ChatRequest` 位于官方私有模块，**仅哨兵测试允许导入**（产品层由 Task 7 依赖方向护栏拦截） | 哨兵测试写法 |
| F-10 | WS 路由 `/asr/realtime` 须递归遍历 `_IncludedRouter.original_router` 才可见（`app.openapi()` 不含 WS） | N-05 检查实现 |

## 全局约束（继承总纲 §2，任务内不重述）

- 提交信息 Conventional Commits（GUARDRAIL-01，Task 7 落钩子；此前任务即按此格式提交）。
- 术语守 glossary；本文档与代码标识禁用词零命中。
- 本阶段不建 admin 工具链、不建任何 schema 管线（ADR-022）、不预设 CI 平台语法。
- 每个任务结束 commit；命令均在仓库根 `/Users/flonchou/Code/GitCode/uwork` 执行（`cd` 进子目录的命令除外）。

---

### Task 1: 仓库初始化与四资产登记

**Files:**
- Create: `.gitignore`、`.editorconfig`、`README.md`、`uwork-console/README.md`

**Interfaces:** 产出仓库根目录结构与 git 仓库（`main` 分支）；后续任务在此根下建 `uwork-client/backend/ uwork-client/frontend/ uwork-server/`。

- [x] **Step 1: git 初始化**

```bash
cd /Users/flonchou/Code/GitCode/uwork && git init -b main
```

- [x] **Step 2: 写根文件**

`.gitignore`：

```gitignore
# Python
__pycache__/
*.pyc
.venv/
.pytest_cache/
.ruff_cache/
.mypy_cache/

# Node
node_modules/
uwork-client/frontend/out/
uwork-client/frontend/.emptyrun/

# Java
uwork-server/target/

# IDE / OS
.idea/
.vscode/
.DS_Store
```

`.editorconfig`：

```ini
root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
trim_trailing_whitespace = true

[*.md]
trim_trailing_whitespace = false
```

`README.md`：

```markdown
# UWork

以通用「专家工作台」为底座、主聚焦政务文档整理的桌面 Agent 平台。

- 需求：[docs/design/](docs/specs/README.md)
- 设计：[docs/design/](docs/specs/README.md)
- 实施计划：[docs/plans/implementation-plan-2026-11.md](docs/plans/implementation-plan-2026-11.md)
```

`uwork-console/README.md`：

```markdown
# admin

平台运营后台（阶段 3 落地工具链与内容；当前仅目录登记）。
```

- [x] **Step 3: 验证与提交**

```bash
git add .gitignore .editorconfig README.md uwork-console/README.md docs/
git status
git commit -m "chore: 初始化仓库与四资产登记"
```

Expected: `git log --oneline` 出现首条提交；`git status` 干净（`.idea/` 被忽略）。

---

### Task 2: kernel uv 工程与钉版

**Files:**
- Create: `uwork-client/backend/pyproject.toml`、`uwork-client/backend/uwork_kernel/__init__.py`、`uwork-client/backend/tests/test_green.py`、`uwork-client/backend/uv.lock`（生成）

**Interfaces:**
- Produces: Python 包 `uwork_kernel`（空包）；依赖钉版 `agentscope==2.0.12` + F-1 extras 组合；测试命令 `cd uwork-client/backend && uv run pytest -q`。

- [x] **Step 1: 写 pyproject 与空包**

`uwork-client/backend/pyproject.toml`：

```toml
[project]
name = "uwork-kernel"
version = "0.1.0"
requires-python = ">=3.12"
dependencies = [
    "agentscope[service,storage-sql,vdb-qdrant,memory-reme,rag,tools]==2.0.12",
    "aiosqlite>=0.20",
]

[dependency-groups]
dev = [
    "pytest>=8",
    "ruff>=0.8",
    "mypy>=1.13",
]

[tool.ruff]
line-length = 100
target-version = "py312"

[tool.ruff.lint]
select = ["E", "F", "I", "UP", "B"]

[tool.mypy]
strict = true
files = ["uwork_kernel"]

[tool.pytest.ini_options]
testpaths = ["tests"]
```

`uwork-client/backend/uwork_kernel/__init__.py`：

```python
```

（空文件，占位包。）

- [x] **Step 2: 安装并生成锁文件**

```bash
cd uwork-client/backend && uv sync
```

Expected: `uv.lock` 生成且含 `agentscope==2.0.12`；`uv run python -c "import agentscope; print(agentscope.__version__)"` 输出 `2.0.12`。

- [x] **Step 3: 写首个测试（版本钉版断言）**

`uwork-client/backend/tests/test_green.py`：

```python
import agentscope


def test_agentscope_pinned_version():
    assert agentscope.__version__ == "2.0.12"
```

- [x] **Step 4: 跑测试与静态检查**

```bash
cd uwork-client/backend && uv run pytest -q && uv run ruff check . && uv run mypy
```

Expected: 1 passed；ruff 无发现；mypy 对空包零错误。

- [x] **Step 5: 提交**

```bash
git add uwork-client/backend/pyproject.toml uwork-client/backend/uv.lock uwork-client/backend/uwork_kernel/__init__.py uwork-client/backend/tests/test_green.py
git commit -m "build(kernel): uv 工程与 agentscope 2.0.12 钉版"
```

---

### Task 3: 官方 API 37 项存在性哨兵

**Files:**
- Create: `uwork-client/backend/tests/conftest.py`、`uwork-client/backend/tests/test_sentinel.py`

**Interfaces:**
- Consumes: Task 2 的 uv 环境。
- Produces: 37 项哨兵（`uwork-client/backend/tests/test_sentinel.py` 为唯一登记处）；`official_app` fixture（Task 4 复用）。

注册口径：架构 §8 的 37 项 = 基础 30（28 个符号项，其中 5 项为同 OFFICIAL 编号的家族项 + `skill_paths`/`default_mcps` 两个装配检查）+ 2.0.12 采纳面 7 项。基础面历史「28 个 API」原件在仓外基线，本表按 C-2 命名组逐符号展开，覆盖其全部符号。

- [x] **Step 1: 写 conftest**

`uwork-client/backend/tests/conftest.py`：

```python
import pytest
from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager


@pytest.fixture
def official_app(tmp_path):
    # 绝对路径 SQLite URL 需四斜杠（F-3）
    db = tmp_path / "engine.db"
    return create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{db}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=str(tmp_path)),
    )
```

- [x] **Step 2: 写哨兵测试**

`uwork-client/backend/tests/test_sentinel.py`：

```python
"""官方 API 存在性哨兵：37 项（基础 30 + 2.0.12 采纳面 7，架构 §8）。

符号→模块映射为 2026-11-18 对 agentscope==2.0.12 的实测结果。
含私有模块的项（S-12/S-24/N-01）仅哨兵测试允许导入；
产品层（uwork_kernel 包）由 scripts/guardrails/dep-direction.py 拦截私有导入。
"""

import importlib
import inspect
from pathlib import Path

import pytest
from starlette.routing import WebSocketRoute

SYMBOL_ITEMS = [
    ("S-01", [("agentscope.app", "create_app")]),
    ("S-02", [("agentscope.app", "SubAgentTemplate")]),
    ("S-03", [("agentscope.agent", "ContextConfig")]),
    ("S-04", [("agentscope.workspace", "Offloader")]),
    ("S-05", [("agentscope.workspace", "LocalWorkspace")]),
    ("S-06", [("agentscope.app.workspace_manager", "LocalWorkspaceManager")]),
    ("S-07", [("agentscope.permission", "PermissionEngine")]),
    ("S-08", [("agentscope.app.storage", "TeamRecord")]),
    ("S-09", [("agentscope.pipeline", "TeamMember")]),
    ("S-10", [("agentscope.pipeline", "TeamPipeline")]),
    ("S-11", [("agentscope.middleware", "ReMeMiddleware"), ("agentscope.middleware", "MiddlewareBase")]),
    ("S-12", [("agentscope.app._manager", "SchedulerManager")]),
    (
        "S-13",
        [
            ("agentscope.rag", "KnowledgeBase"),
            ("agentscope.rag", "QdrantStore"),
            ("agentscope.middleware", "RAGMiddleware"),
        ],
    ),
    ("S-14", [("agentscope.app.storage", "AsyncSQLAlchemyStorage")]),
    ("S-15", [("agentscope.app.storage", "SessionConfig")]),
    ("S-16", [("agentscope.app.message_bus", "InMemoryMessageBus")]),
    ("S-17", [("agentscope.middleware", "TracingMiddleware")]),
    ("S-18", [("agentscope.event", "ModelCallEndEvent")]),
    ("S-19", [("agentscope.message", "ThinkingBlock")]),
    ("S-20", [("agentscope.app.access", "ResourceAccessPolicyBase")]),
    ("S-21", [("agentscope.model", "ModelCard")]),
    ("S-22", [("agentscope.model", "ChatModelBase")]),
    ("S-23", [("agentscope.credential", "CredentialFactory")]),
    ("S-24", [("agentscope.app._service", "get_model")]),
    ("S-25", [("agentscope.app.deps", "get_current_user_id")]),
    ("S-26", [("agentscope.skill", "LocalSkillLoader")]),
    ("S-27", [("agentscope.mcp", "MCPClient")]),
    (
        "S-28",
        [
            ("agentscope.tool", "Toolkit"),
            ("agentscope.tool", "FunctionTool"),
            ("agentscope.tool", "MCPTool"),
        ],
    ),
]

ASSEMBLY_ITEMS = ["S-29:skill_paths", "S-30:default_mcps"]


@pytest.mark.parametrize(
    "item_id,imports", SYMBOL_ITEMS, ids=[i[0] for i in SYMBOL_ITEMS]
)
def test_symbol_exists(item_id, imports):
    for module_name, symbol in imports:
        module = importlib.import_module(module_name)
        assert hasattr(module, symbol), f"{item_id}: {module_name}.{symbol} 不存在"


@pytest.mark.parametrize("item", ASSEMBLY_ITEMS, ids=lambda i: i.split(":")[0])
def test_assembly_param_exists(item):
    from agentscope.app.workspace_manager import LocalWorkspaceManager

    param = item.split(":")[1]
    params = inspect.signature(LocalWorkspaceManager.__init__).parameters
    assert param in params


def test_chat_model_base_has_parameters():
    from agentscope.model import ChatModelBase

    assert hasattr(ChatModelBase, "Parameters")


def test_sentinel_registry_count():
    assert len(SYMBOL_ITEMS) + len(ASSEMBLY_ITEMS) + 7 == 37


def walk_routes(routes):
    for route in routes:
        included = getattr(route, "original_router", None)
        if included is not None and getattr(included, "routes", None) is not None:
            yield from walk_routes(included.routes)
            continue
        inner = getattr(route, "routes", None)
        if inner is not None:
            yield from walk_routes(inner)
            continue
        yield route


def test_n01_client_external_tools_field():
    from agentscope.app._router._schema import ChatRequest
    from agentscope.event import ExternalExecutionResultEvent  # noqa: F401

    assert "client_external_tools" in ChatRequest.model_fields


def test_n02_builtin_ask_user_name():
    import agentscope.app._client_external_tool as module

    source = Path(module.__file__).read_text(encoding="utf-8")
    assert '"AskUser"' in source


def test_n03_chat_queue_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/chat/queue"]
    assert "patch" in paths["/chat/queue/order"]
    assert {"patch", "delete"} <= set(paths["/chat/queue/{item_id}"])
    assert "post" in paths["/chat/queue/{item_id}/steer"]


def test_n04_steering_symbols():
    from agentscope.middleware import SteeringInput, SteeringMiddleware  # noqa: F401


def test_n05_asr_face(official_app):
    from agentscope.asr import DashScopeASRModel, DashScopeRealtimeASRModel  # noqa: F401

    paths = official_app.openapi()["paths"]
    assert "post" in paths["/asr/transcriptions"]
    assert "post" in paths["/asr/realtime/token"]
    ws_paths = {
        route.path
        for route in walk_routes(official_app.routes)
        if isinstance(route, WebSocketRoute)
    }
    assert "/asr/realtime" in ws_paths


def test_n06_skill_replacement_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/workspace/skill"]
    assert "delete" in paths["/workspace/skill/{skill_name}"]


def test_n07_background_task_readonly_endpoints(official_app):
    paths = official_app.openapi()["paths"]
    assert "get" in paths["/background-tasks"]
    assert "get" in paths["/background-tasks/{task_id}"]
    assert set(paths["/background-tasks"]) == {"get"}
```

- [x] **Step 3: 跑测试**

```bash
cd uwork-client/backend && uv run pytest tests/test_sentinel.py -v
```

Expected: 37 项相关断言全部 passed（28 符号 + 2 装配 + Parameters + 计数自检 + N-01~N-07）。

- [x] **Step 4: 红验（架构 §13.7）**

临时把 `S-01` 的符号改为 `create_app_x`，重跑：

```bash
cd uwork-client/backend && uv run pytest tests/test_sentinel.py::test_symbol_exists -q
```

Expected: S-01 FAIL（`create_app_x 不存在`）。恢复原符号后重跑全绿。

- [x] **Step 5: 提交**

```bash
git add uwork-client/backend/tests/conftest.py uwork-client/backend/tests/test_sentinel.py
git commit -m "test(kernel): 官方 API 37 项存在性哨兵"
```

---

### Task 4: 官方骨架空跑

**Files:**
- Create: `uwork-client/backend/uwork_kernel/emptyrun.py`、`uwork-client/backend/tests/test_official_skeleton.py`

**Interfaces:**
- Consumes: Task 2 uv 环境；Task 3 `official_app` 不复用（空跑用独立 `build_app`，因需同一数据根跨进程重启）。
- Produces: `uwork_kernel.emptyrun`（可执行模块：`uv run --project kernel python -m uwork_kernel.emptyrun --port N --data-root DIR`；阶段 1 由正式装配替换后删除）；空跑测试四判据（启动/lifecycle/SSE/重启恢复）。

- [x] **Step 1: 写空跑载体**

`uwork-client/backend/uwork_kernel/emptyrun.py`：

```python
"""官方骨架空跑载体（阶段 0 验证用；阶段 1 由正式装配替换后删除）。"""

import argparse
from pathlib import Path

import uvicorn
from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager


def build_app(data_root: str):
    db = Path(data_root) / "engine.db"
    return create_app(
        storage=AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{db}"),
        message_bus=InMemoryMessageBus(),
        workspace_manager=LocalWorkspaceManager(basedir=data_root),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="官方骨架空跑服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--data-root", required=True)
    args = parser.parse_args()
    uvicorn.Server(
        uvicorn.Config(
            build_app(args.data_root),
            host=args.host,
            port=args.port,
            lifespan="on",
        )
    ).run()
```

- [x] **Step 2: 写空跑测试**

`uwork-client/backend/tests/test_official_skeleton.py`：

```python
"""官方骨架空跑：lifespan 启动、建档/建会话、SSE 通道、跨进程重启恢复。"""

import asyncio
import threading
import time

import httpx
import uvicorn

from uwork_kernel.emptyrun import build_app

HEADERS = {"x-user-id": "emptyrun-account"}


def start_server(app, port=0):
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error", lifespan="on")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(200):
        if server.started:
            return server
        time.sleep(0.1)
    raise AssertionError("官方骨架服务 20s 内未启动")


def stop_server(server):
    server.should_exit = True
    for _ in range(100):
        if not server.started:
            return
        time.sleep(0.1)


def get_port(server):
    return server.servers[0].sockets[0].getsockname()[1]


def client(base_url):
    # trust_env=False：本机存在畸形代理环境变量（F-8）
    return httpx.AsyncClient(base_url=base_url, headers=HEADERS, trust_env=False)


async def open_session(base_url):
    async with client(base_url) as c:
        agent = await c.post(
            "/agent/", json={"name": "emptyrun-agent", "model": "dashscope/qwen-plus"}
        )
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["agent_id"]
        session = await c.post(
            "/sessions/", json={"name": "emptyrun-session", "agent_id": agent_id}
        )
        assert session.status_code == 201, session.text
        session_id = session.json()["session_id"]
        stream = await c.send(
            c.build_request("GET", f"/sessions/{session_id}/stream"), stream=True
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


def test_official_skeleton_lifecycle_and_restart(tmp_path):
    data_root = tmp_path / "data"
    data_root.mkdir()

    server1 = start_server(build_app(str(data_root)))
    base1 = f"http://127.0.0.1:{get_port(server1)}"
    agent_id, session_id = asyncio.run(open_session(base1))
    stop_server(server1)

    server2 = start_server(build_app(str(data_root)))
    base2 = f"http://127.0.0.1:{get_port(server2)}"
    asyncio.run(verify_persistence(base2, agent_id, session_id))
    stop_server(server2)
```

- [x] **Step 3: 跑测试**

```bash
cd uwork-client/backend && uv run pytest tests/test_official_skeleton.py -v
```

Expected: `test_official_skeleton_lifecycle_and_restart` PASSED（含 SSE 头断言与重启恢复断言）。

- [x] **Step 4: 命令行载体自证（供 Task 5 冒烟与人工复验）**

```bash
cd uwork-client/backend && uv run python -m uwork_kernel.emptyrun --port 18411 --data-root /tmp/uwork-emptyrun-manual &
sleep 8 && curl -s -H "x-user-id: probe" http://127.0.0.1:18411/health | head -c 200; kill %1
```

Expected: 输出含 `"status":"ok"` 与 `"version":"2.0.12"`。

- [x] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/emptyrun.py uwork-client/backend/tests/test_official_skeleton.py
git commit -m "test(kernel): 官方骨架空跑（lifespan/SSE/重启恢复）与空跑载体"
```

---

### Task 5: client Electron 最小壳与内核拉起冒烟

**Files:**
- Create: `uwork-client/frontend/package.json`、`uwork-client/frontend/tsconfig.json`、`uwork-client/frontend/src/main/index.ts`、`uwork-client/frontend/src/main/kernel.ts`、`uwork-client/frontend/src/renderer/index.html`

**Interfaces:**
- Consumes: Task 4 `uwork_kernel.emptyrun`（`uv run --project <repo>/kernel python -m uwork_kernel.emptyrun`）。
- Produces: `KernelSupervisor`（spawn/health/stop，阶段 1 登录壳复用）；`pnpm smoke:kernel` 冒烟入口（退出码 0/1，stdout `SMOKE_PASS agentscope=2.0.12`）。

- [x] **Step 1: 写工程文件**

`uwork-client/frontend/package.json`（依赖版本经 Step 2 命令落定，不手写）：

```json
{
  "name": "uwork-client",
  "private": true,
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "typecheck": "tsc --noEmit",
    "smoke:kernel": "electron-vite build && electron out/main/index.js --smoke-kernel"
  }
}
```

`uwork-client/frontend/tsconfig.json`：

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2023"],
    "types": ["node"],
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
```

- [x] **Step 2: 安装依赖（electron 二进制体积较大）**

```bash
cd uwork-client/frontend && pnpm add -D electron electron-vite typescript vite @types/node
```

- [x] **Step 3: 写主进程与渲染页**

`uwork-client/frontend/src/main/kernel.ts`：

```typescript
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";

const clientRoot = path.resolve(__dirname, "..", "..");

export class KernelSupervisor {
  private child: ChildProcess | null = null;

  async start(): Promise<number> {
    const port = 18100 + Math.floor(Math.random() * 800);
    const kernelProject = path.resolve(clientRoot, "..", "backend");
    const dataRoot = path.join(clientRoot, ".emptyrun");
    this.child = spawn(
      "uv",
      [
        "run",
        "--project",
        kernelProject,
        "python",
        "-m",
        "uwork_kernel.emptyrun",
        "--port",
        String(port),
        "--data-root",
        dataRoot,
      ],
      { stdio: "ignore" }
    );
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await this.healthy(port)) return port;
      await sleep(300);
    }
    throw new Error("内核空跑服务 60s 内未就绪");
  }

  private async healthy(port: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "x-user-id": "emptyrun-account" },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    this.child?.kill();
    this.child = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
```

`uwork-client/frontend/src/main/index.ts`：

```typescript
import { app, BrowserWindow } from "electron";
import path from "node:path";
import { KernelSupervisor } from "./kernel";

const smokeKernel = process.argv.includes("--smoke-kernel");
const headers = { "x-user-id": "emptyrun-account" };

async function runSmoke(): Promise<void> {
  const supervisor = new KernelSupervisor();
  const port = await supervisor.start();
  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`, { headers });
    const healthBody = (await health.json()) as { status: string; version: string };
    if (!health.ok || healthBody.status !== "ok") {
      throw new Error(`health 异常: ${JSON.stringify(healthBody)}`);
    }
    const agent = await fetch(`${base}/agent/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-agent", model: "dashscope/qwen-plus" }),
    });
    const agentId = ((await agent.json()) as { agent_id: string }).agent_id;
    const session = await fetch(`${base}/sessions/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-session", agent_id: agentId }),
    });
    const sessionId = ((await session.json()) as { session_id: string }).session_id;
    const stream = await fetch(`${base}/sessions/${sessionId}/stream`, { headers });
    const contentType = stream.headers.get("content-type") ?? "";
    if (!stream.ok || !contentType.startsWith("text/event-stream")) {
      throw new Error(`SSE 通道异常: ${stream.status} ${contentType}`);
    }
    console.log(`SMOKE_PASS agentscope=${healthBody.version}`);
  } finally {
    await supervisor.stop();
  }
}

void app.whenReady().then(async () => {
  if (smokeKernel) {
    try {
      await runSmoke();
      app.exit(0);
    } catch (err) {
      console.error("SMOKE_FAIL", err);
      app.exit(1);
    }
    return;
  }
  const win = new BrowserWindow({ width: 1024, height: 700 });
  await win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
```

`uwork-client/frontend/src/renderer/index.html`：

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <title>UWork</title>
  </head>
  <body></body>
</html>
```

- [x] **Step 4: 类型检查与构建**

```bash
cd uwork-client/frontend && pnpm typecheck && pnpm build
```

Expected: tsc 零错误；`out/main/index.js` 生成。

- [x] **Step 5: 内核拉起冒烟（ADR-003 空跑判定）**

```bash
cd uwork-client/frontend && pnpm smoke:kernel
```

Expected: stdout 含 `SMOKE_PASS agentscope=2.0.12`，退出码 0。

- [x] **Step 6: 提交**

```bash
git add uwork-client/frontend/package.json uwork-client/frontend/pnpm-lock.yaml uwork-client/frontend/tsconfig.json uwork-client/frontend/src
git commit -m "feat(client): Electron 最小壳与内核拉起冒烟"
```

---

### Task 6: cloud Spring Boot 最小工程

**Files:**
- Create: `uwork-server/`（initializr 生成骨架 + 增补 `uwork-server/src/main/java/com/uwork/cloud/api/HealthController.java`、`uwork-server/src/main/java/com/uwork/cloud/api/GlobalExceptionHandler.java`、`uwork-server/src/test/java/com/uwork/cloud/HealthTest.java`）

**Interfaces:**
- Produces: 可构建可测试的 cloud 骨架；`GET /healthz` → `{"status":"UP"}`；全局异常返回 RFC 9457 ProblemDetail（`type/title/status/code/detail/trace_id`，架构 §4 错误体基线，阶段 1 扩错误码登记）。

- [x] **Step 1: 查官方 initializr 最新 4.1.x 版本并生成骨架**

```bash
curl -fsSL "https://start.spring.io/metadata/client" -o /tmp/spring-meta.json
grep -o '"id":"4\.1\.[0-9]*"' /tmp/spring-meta.json | sort -V | tail -1
```

取输出的版本号（下称 `4.1.x`），生成：

```bash
mkdir -p uwork-server
curl -fsSL "https://start.spring.io/starter.tgz" \
  -d type=maven-project \
  -d bootVersion=4.1.x \
  -d javaVersion=25 \
  -d groupId=com.uwork \
  -d artifactId=uwork-cloud \
  -d name=uwork-cloud \
  -d packageName=com.uwork.cloud \
  -d dependencies=web \
| tar -xz -C uwork-server
```

（`4.1.x` 替换为上一步实际版本；保留生成的 mvnw 与 .mvn。）

- [x] **Step 2: 增补健康端点、RFC 9457 异常处理与测试**

`uwork-server/src/main/java/com/uwork/cloud/api/HealthController.java`：

```java
package com.uwork.cloud.api;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {

    @GetMapping("/healthz")
    public Map<String, String> health() {
        return Map.of("status", "UP");
    }
}
```

`uwork-server/src/main/java/com/uwork/cloud/api/GlobalExceptionHandler.java`：

```java
package com.uwork.cloud.api;

import java.net.URI;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {

    public static final String CODE_INTERNAL_ERROR = "INTERNAL_ERROR";

    @ExceptionHandler(IllegalStateException.class)
    ProblemDetail handleIllegalState(IllegalStateException e) {
        ProblemDetail pd = ProblemDetail.forStatusAndDetail(
                HttpStatus.INTERNAL_SERVER_ERROR, e.getMessage());
        pd.setTitle("Internal error");
        pd.setType(URI.create("about:blank"));
        pd.setProperty("code", CODE_INTERNAL_ERROR);
        pd.setProperty("trace_id", UUID.randomUUID().toString());
        return pd;
    }
}
```

`uwork-server/src/test/java/com/uwork/cloud/HealthTest.java`：

```java
package com.uwork.cloud;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.cloud.api.GlobalExceptionHandler;
import com.uwork.cloud.api.HealthController;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

class HealthTest {

    @RestController
    static class BoomController {
        @GetMapping("/boom")
        String boom() {
            throw new IllegalStateException("boom");
        }
    }

    private final MockMvc mvc = MockMvcBuilders
            .standaloneSetup(new HealthController(), new BoomController())
            .setControllerAdvice(new GlobalExceptionHandler())
            .build();

    @Test
    void healthIsUp() throws Exception {
        mvc.perform(get("/healthz"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"));
    }

    @Test
    void errorBodyFollowsRfc9457() throws Exception {
        mvc.perform(get("/boom"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.title").value("Internal error"))
                .andExpect(jsonPath("$.status").value(500))
                .andExpect(jsonPath("$.detail").value("boom"))
                .andExpect(jsonPath("$.code").value("INTERNAL_ERROR"))
                .andExpect(jsonPath("$.trace_id").isNotEmpty());
    }

    @SpringBootTest
    static class ContextTest {
        @Test
        void contextLoads() {
        }
    }
}
```

删除 initializr 生成的示例测试类（如 `UworkCloudApplicationTests.java`，避免与 `ContextTest` 重复）。

- [x] **Step 3: 构建与测试（本机 JDK 26，按 release 25 编译）**

```bash
cd uwork-server && mvn -q test
```

Expected: BUILD SUCCESS；3 个用例通过（health、RFC 9457 错误体、context loads）。

- [x] **Step 4: 提交**

```bash
git add uwork-server/
git commit -m "build(cloud): Spring Boot 最小工程与 RFC 9457 错误体基线"
```

---

### Task 7: 本机护栏脚本、提交钩子与 glossary 允许区修正

**Files:**
- Create: `scripts/guardrails/terms.py`、`scripts/guardrails/doc-links.py`、`scripts/guardrails/dep-direction.py`、`scripts/hooks/commit-msg`、`Makefile`
- Modify: `docs/specs/glossary.md`（A.5 允许区两处）

**Interfaces:**
- Produces: `make guardrails`（GUARDRAIL-01 由钩子承载）、`make check` 一键全查；`git config core.hooksPath scripts/hooks`（bootstrap 一次）。

存量预检结论（2026-11-18 实测）：活文档在「§6/§2.5 节界允许区 + `auto_renew`/`auto_memory`/`auto_dream` 字段名豁免」口径下零残留命中；文档链接零断链。`auto_*` 三词为 README §6.1「官方字段名必要引用除外」的既定豁免，落 glossary 登记。

- [x] **Step 1: 写术语扫描**

`scripts/guardrails/terms.py`：

```python
#!/usr/bin/env python3
"""GUARDRAIL-06 术语扫描：glossary A.5 禁用词在活文档与代码零命中。

允许区按 A.5：glossary.md 全文（A.4/A.5 自身）、overview.md §6、software-design/ §2.5。
docs/reports/ 为冻结过程证据，不在扫描面。A.5 原文为固定字符串口径，扫描面扩至代码后
旧表前缀类按标识符边界匹配（避免 code_/node_ 类误报）；auto_renew/auto_memory/auto_dream
为已登记字段名豁免（README §6.1「官方字段名必要引用除外」）。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

WORD_PATTERNS = [
    "数字员工", "团长", "主代理", "主智能体", "租户", "点数", "费率", "IM 渠道", "登录通道",
    r"\bDE\b", r"\bKPB\b", r"\bkpb\b", r"\bSOP\b", r"\bDEK\b", r"LK-[0-9]",
]
PREFIX_PATTERNS = [
    r"(?<![A-Za-z0-9_])acgo_",
    r"(?<![A-Za-z0-9_])de_",
    r"(?<![A-Za-z0-9_])dk_",
    r"(?<![A-Za-z0-9_])act_",
    r"(?<![A-Za-z0-9_])acm_",
    r"(?<![A-Za-z0-9_])ack_",
    r"(?<![A-Za-z0-9_])acsm_",
    r"(?<![A-Za-z0-9_])auto_(?!renew\b|memory\b|dream\b)",
    r"(?<![A-Za-z0-9_])sop_",
    r"(?<![A-Za-z0-9_])aco_",
    r"(?<![A-Za-z0-9_])wd_",
]
COMBINED = re.compile("|".join(WORD_PATTERNS + PREFIX_PATTERNS))

SCAN_ROOTS = [
    "docs/requirements", "docs/design", "docs/plans", "README.md",
    "uwork-client/backend/uwork_kernel", "uwork-client/frontend/src", "uwork-server/src", "uwork-console",
]
SKIP_FILES = {Path("docs/specs/glossary.md")}
SECTION_ALLOWS = {
    Path("docs/specs/overview.md"): r"^## 6\. ",
    Path("docs/design/software-design/"): r"^## 2\.5 ",
}
SIBLING_HEADING = re.compile(r"^## ")
TEXT_SUFFIXES = {
    ".md", ".py", ".ts", ".tsx", ".js", ".mjs", ".json",
    ".java", ".xml", ".yml", ".yaml", ".html", ".toml", ".sql",
}


def allowed_lines(path: Path) -> set[int]:
    start = SECTION_ALLOWS.get(path.relative_to(ROOT))
    if start is None:
        return set()
    pattern = re.compile(start)
    allowed: set[int] = set()
    inside = False
    for lineno, line in enumerate(
        path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
    ):
        if not inside:
            if pattern.match(line):
                inside = True
                allowed.add(lineno)
            continue
        if SIBLING_HEADING.match(line):
            inside = False
            continue
        allowed.add(lineno)
    return allowed


def scan_files():
    for root in SCAN_ROOTS:
        base = ROOT / root
        if base.is_file():
            yield base
        elif base.is_dir():
            for f in sorted(base.rglob("*")):
                if f.is_file() and f.suffix in TEXT_SUFFIXES:
                    yield f


def main() -> int:
    violations = []
    for f in scan_files():
        if f.relative_to(ROOT) in SKIP_FILES:
            continue
        allowed = allowed_lines(f)
        for lineno, line in enumerate(
            f.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
        ):
            if lineno in allowed:
                continue
            if COMBINED.search(line):
                violations.append(f"{f.relative_to(ROOT)}:{lineno}:{line.strip()[:80]}")
    if violations:
        print("GUARDRAIL-06 术语违规：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-06 通过：禁用词零命中")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

- [x] **Step 2: 写文档链接与依赖方向扫描**

`scripts/guardrails/doc-links.py`：

```python
#!/usr/bin/env python3
"""GUARDRAIL-12：根 README 与 docs/ 的相对 Markdown 链接可解析（查文件存在，锚点不校验）。"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LINK_RE = re.compile(r"\[[^\]]*\]\(([^)\s]+)\)")


def md_files():
    readme = ROOT / "README.md"
    if readme.is_file():
        yield readme
    for directory in ("docs/requirements", "docs/design", "docs/plans", "docs/reports"):
        d = ROOT / directory
        if d.is_dir():
            yield from sorted(d.rglob("*.md"))


def main() -> int:
    violations = []
    for f in md_files():
        text = f.read_text(encoding="utf-8", errors="replace")
        for match in LINK_RE.finditer(text):
            target = match.group(1).lstrip("<").rstrip(">")
            if target.startswith(("http://", "https://", "mailto:", "#")):
                continue
            path_part = target.split("#", 1)[0]
            if not path_part:
                continue
            if not (f.parent / path_part).resolve().exists():
                violations.append(f"{f.relative_to(ROOT)} -> {target}")
    if violations:
        print("GUARDRAIL-12 文档链接断链：")
        for v in violations:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-12 通过：相对链接全部可解析")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

`scripts/guardrails/dep-direction.py`：

```python
#!/usr/bin/env python3
"""GUARDRAIL-14 依赖方向与官方源码边界：
内核产品层禁导入 agentscope 私有模块与 monkeypatch；渲染层禁导入 electron；
uwork-server/uwork-console 禁引用 uwork-client 资产。哨兵测试的私有导入不在本扫描面（tests/ 排除）。
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def violations() -> list[str]:
    found = []

    private_import = re.compile(r"(?:from|import)\s+agentscope(?:\.[A-Za-z0-9_]+)*\._")
    for f in (ROOT / "uwork-client/backend/uwork_kernel").rglob("*.py"):
        for lineno, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
            if private_import.search(line):
                found.append(f"{f.relative_to(ROOT)}:{lineno}: 私有模块导入 {line.strip()[:80]}")
            if "monkeypatch" in line:
                found.append(f"{f.relative_to(ROOT)}:{lineno}: monkeypatch {line.strip()[:80]}")

    electron_import = re.compile(r"(?:from\s+['\"]electron|require\(['\"]electron)")
    renderer = ROOT / "uwork-client/frontend/src/renderer"
    if renderer.is_dir():
        for f in renderer.rglob("*"):
            if f.is_file() and f.suffix in {".ts", ".tsx", ".js", ".jsx"}:
                for lineno, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1):
                    if electron_import.search(line):
                        found.append(f"{f.relative_to(ROOT)}:{lineno}: 渲染层导入 electron")

    cross_ref = re.compile(r"\.\./uwork-client|uwork_kernel")
    for directory in ("uwork-server", "uwork-console"):
        d = ROOT / directory
        if not d.is_dir():
            continue
        for f in d.rglob("*"):
            if f.is_file() and f.suffix in {".java", ".xml", ".yml", ".yaml", ".ts", ".tsx", ".json"}:
                for lineno, line in enumerate(f.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
                    if cross_ref.search(line):
                        found.append(f"{f.relative_to(ROOT)}:{lineno}: 跨资产引用 {line.strip()[:80]}")
    return found


def main() -> int:
    found = violations()
    if found:
        print("GUARDRAIL-14 依赖方向违规：")
        for v in found:
            print(f"  {v}")
        return 1
    print("GUARDRAIL-14 通过：依赖方向与官方边界无违规")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

- [x] **Step 3: 写提交钩子与 Makefile**

`scripts/hooks/commit-msg`（`chmod +x`）：

```bash
#!/usr/bin/env bash
# GUARDRAIL-01：Conventional Commits（总纲阶段 0 登记口径）
set -euo pipefail
first_line=$(head -n 1 "$1")
pattern='^(feat|fix|docs|test|refactor|perf|build|ci|chore|revert)(\([a-z0-9/-]+\))?(!)?: .+'
if ! [[ $first_line =~ $pattern ]]; then
  echo "GUARDRAIL-01 提交格式不符（须为 Conventional Commits）: $first_line" >&2
  exit 1
fi
if ((${#first_line} > 100)); then
  echo "GUARDRAIL-01 首行超过 100 字符: ${#first_line}" >&2
  exit 1
fi
```

`Makefile`：

```make
.PHONY: bootstrap guardrails terms doc-links dep-direction kernel-test kernel-lint client-check cloud-test check

bootstrap:
	git config core.hooksPath scripts/hooks

guardrails: terms doc-links dep-direction

terms:
	python3 scripts/guardrails/terms.py

doc-links:
	python3 scripts/guardrails/doc-links.py

dep-direction:
	python3 scripts/guardrails/dep-direction.py

kernel-test:
	cd uwork-client/backend && uv run pytest -q

kernel-lint:
	cd uwork-client/backend && uv run ruff check . && uv run mypy

client-check:
	cd uwork-client/frontend && pnpm typecheck

cloud-test:
	cd uwork-server && mvn -q test

check: guardrails kernel-test kernel-lint client-check cloud-test
```

- [x] **Step 4: glossary A.5 允许区修正（两处）**

`docs/specs/glossary.md` A.5 列表：

旧（第 3 行）：
```
3. software-design/ §4 旧表处置总表（原 data-model §4「旧表映射总表」）；
```
新：
```
3. software-design/ §2.5 旧表映射总表（原 data-model §4，并入软件设计后节号为 §2.5）；
```

末尾追加：
```
6. docs/reports/（调研与过程记录，冻结证据，不参与活文档扫描）；
7. 字段名豁免：`auto_renew`/`auto_memory`/`auto_dream` 为已登记业务/官方字段名（§6.1 官方字段名必要引用除外口径的机制化）。
```

- [x] **Step 5: 启用钩子并全量跑绿**

```bash
make bootstrap && make check
```

Expected: 四项护栏通过 + kernel 测试/静态检查 + client typecheck + cloud 测试全绿。

- [x] **Step 6: 提交**

```bash
git add scripts/ Makefile docs/specs/glossary.md
git commit -m "chore: 本机护栏脚本、提交钩子与 glossary 允许区修正"
```

---

### Task 8: 红验收口与验证报告

**Files:**
- Create: `docs/reports/verify-foundation-phase0-2026-11.md（历史件，已清理）`

**Interfaces:** 产出阶段 0 验收门证据（总纲 §3 阶段 0 行）；报告命名按 docs/README「类型-主题-YYYY-MM」。

- [x] **Step 1: 逐条红验（故意违规→防线命中→恢复）**

```bash
# GUARDRAIL-01
git commit --allow-empty -m "bad format message"; echo "exit=$?"
# 期望 exit=1 且输出 GUARDRAIL-01（不产生提交）

# GUARDRAIL-06
printf '租户\n' > docs/plans/.redcheck.md
python3 scripts/guardrails/terms.py; echo "exit=$?"
# 期望 exit=1；随后 rm docs/plans/.redcheck.md

# GUARDRAIL-12
printf '[x](./no-such-file.md)\n' > docs/plans/.redcheck.md
python3 scripts/guardrails/doc-links.py; echo "exit=$?"
# 期望 exit=1；随后 rm docs/plans/.redcheck.md

# GUARDRAIL-14
printf 'from agentscope.app._manager import SchedulerManager\n' > uwork-client/backend/uwork_kernel/redcheck.py
python3 scripts/guardrails/dep-direction.py; echo "exit=$?"
# 期望 exit=1（私有模块导入）；随后 rm uwork-client/backend/uwork_kernel/redcheck.py

# 哨兵红验（Task 3 Step 4 已做，此处引用其结果）
```

- [x] **Step 2: 全量终验**

```bash
make check && cd uwork-client/frontend && pnpm smoke:kernel
```

Expected: 全绿 + `SMOKE_PASS agentscope=2.0.12`。

- [x] **Step 3: 写验证报告**

`docs/reports/verify-foundation-phase0-2026-11.md（历史件，已清理）` 按以下结构（全部填实测值，不留占位）：

```markdown
# 阶段 0 工程底座验证报告（2026-11）

## 1. 工具链实测版本
（node/pnpm/uv/python/java/mvn/git/rg 实际版本号表）

## 2. 哨兵 37 项
（pytest -v 摘要；红验记录）

## 3. 官方骨架空跑
（lifecycle/SSE/重启恢复结果；本报告即总纲「空跑验证报告」）

## 4. Electron 拉起冒烟
（SMOKE_PASS 输出与退出码）

## 5. 护栏红验证据
（每条：违规样本、命令、预期失败、实际 exit 码）

## 6. 已知事实与约束登记
（F-1~F-10 逐条：extras 组合、四斜杠 URL、lifespan 必需、x-user-id 头、
本机代理变量→trust_env=False、JDK 26 编 release 25）

## 7. 已知局限
（哨兵=符号面，行为验证归后续阶段门；Electron 冒烟需本机显示环境；
uvicorn 端口随机分配，并行跑测试套件需注意端口隔离）
```

- [x] **Step 4: 提交**

```bash
git add docs/reports/verify-foundation-phase0-2026-11.md（历史件，已清理）
git commit -m "docs: 阶段 0 红验与验证报告"
```

---

## 自检结论（计划编写时已完成）

1. **总纲映射**：Task 1~8 对应总纲阶段 0 工作流 1~4 与验收门三条（哨兵=Task 3、空跑报告=Task 4/8、护栏红验=Task 8）；契约管线不出现（ADR-022）。
2. **占位扫描**：唯一值待定项为 Task 6 的 Spring Boot 4.1 补丁版本号，取值方式（initializr metadata）与替换规则已写明，非占位。
3. **一致性**：37 项哨兵与架构 §8 逐项对应（含家族项折叠说明）；`emptyrun.py` 在阶段 1 删除的归宿已登记；`KernelSupervisor` 为阶段 1 复用接口。
