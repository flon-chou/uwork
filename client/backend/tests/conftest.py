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
