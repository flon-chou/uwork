"""官方骨架空跑载体（阶段 0 验证用；阶段 1 由正式装配替换后删除）。"""

import argparse
from pathlib import Path
from typing import Any

import uvicorn
from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager


def build_app(data_root: str) -> Any:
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


if __name__ == "__main__":
    main()
