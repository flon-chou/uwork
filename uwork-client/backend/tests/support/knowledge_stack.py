"""知识库官方栈测试夹具：官方 create_app 装配＋KbManager/KbService＋仿真云端。"""

from __future__ import annotations

import asyncio
import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agentscope.app import create_app
from agentscope.app.message_bus import InMemoryMessageBus
from agentscope.app.storage import AsyncSQLAlchemyStorage
from agentscope.app.workspace_manager import LocalWorkspaceManager
from agentscope.rag import ApproxTokenChunker, QdrantStore

from tests.support.knowledge_fake_cloud import FakeCloud
from uwork_kernel.knowledge.base import KbBlobStore, KbManager
from uwork_kernel.knowledge.importer import (
    LOCAL_PARSERS,
    ImportFile,
    OfficialKbApi,
)
from uwork_kernel.knowledge.service import KbService
from uwork_kernel.model.config import AccountMemoryModels
from uwork_kernel.model.gateway import GatewayCredential
from uwork_kernel.platform.runtime_auth import RuntimeAuthState
from uwork_kernel.space.manager import SpaceWorkspaceManager
from uwork_kernel.transport.client import OfficialClient

ACCOUNT = "qz4m2xk7ab3c"
SPACE_ID = "spaaaaaaaaaa01"
AUTH = RuntimeAuthState("login-token", "gateway-token")


class FakeAuxRound:
    """辅助轮替身：记录 (space_id, model_id) 与进出次数，产出固定合成轮标识。"""

    reply_id = "aux_aaaaaaaaaaaa"

    def __init__(self) -> None:
        self.opened: list[tuple[str, str]] = []
        self.entered = 0
        self.exited = 0

    @asynccontextmanager
    async def open(self, *, space_id: str, model_id: str) -> AsyncIterator[str]:
        self.opened.append((space_id, model_id))
        self.entered += 1
        try:
            yield self.reply_id
        finally:
            self.exited += 1


@dataclass
class KbStack:
    service: KbService
    manager: KbManager
    storage: AsyncSQLAlchemyStorage
    vector_store: QdrantStore
    blob_store: KbBlobStore
    cloud: FakeCloud
    aux: FakeAuxRound
    account: str
    account_dir: Path
    app: Any
    spaces: SpaceWorkspaceManager
    platform_db: Path


@asynccontextmanager
async def official_kb_stack(
    tmp_path: Path,
    cloud: FakeCloud,
    *,
    account: str = ACCOUNT,
    aux: FakeAuxRound | None = None,
    space_id_of: Any = None,
) -> AsyncIterator[KbStack]:
    account_dir = tmp_path / "accounts" / account
    account_dir.mkdir(parents=True, exist_ok=True)
    platform_db = account_dir / "platform.db"
    schema_path = (
        Path(__file__).resolve().parents[2]
        / "uwork_kernel"
        / "platform"
        / "schema"
        / "local_schema.sql"
    )
    with sqlite3.connect(platform_db) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        exists = conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table'"
        ).fetchone()[0]
        if exists == 0:
            conn.executescript(schema_path.read_text(encoding="utf-8"))
    spaces_manager = SpaceWorkspaceManager(account_dir)
    engine_db = account_dir / "engine.db"
    storage = AsyncSQLAlchemyStorage(url=f"sqlite+aiosqlite:///{engine_db}")
    message_bus = InMemoryMessageBus()
    workspace_manager = LocalWorkspaceManager(basedir=str(account_dir / "agents"))
    index_dir = account_dir / "knowledge_bases" / "index"
    index_dir.mkdir(parents=True, exist_ok=True)
    vector_store = QdrantStore(path=str(index_dir))
    blob_store = KbBlobStore(account_dir / "knowledge_bases")
    aux_round = aux or FakeAuxRound()
    space_provider = space_id_of or (lambda: SPACE_ID)
    manager = KbManager(
        storage, vector_store, aux_round=aux_round, space_id_of=space_provider
    )
    app = create_app(
        storage=storage,
        message_bus=message_bus,
        workspace_manager=workspace_manager,
        knowledge_base_manager=manager,
        knowledge_parsers=list(LOCAL_PARSERS),
        knowledge_chunkers=[ApproxTokenChunker],
        blob_store=blob_store,
        enable_index_worker=True,
        extra_credentials=[GatewayCredential],
    )
    account_models = AccountMemoryModels(cloud.base_url, auth_state=AUTH)
    async with app.router.lifespan_context(app):
        service = KbService(
            account_id=account,
            account_dir=account_dir,
            official=OfficialClient(app, account, ticket="test-ticket"),
            kb_api=OfficialKbApi(app, account, ticket="test-ticket"),
            manager=manager,
            storage=storage,
            vector_store=vector_store,
            blob_store=blob_store,
            account_models=account_models,
            aux_round=aux_round,
            space_id_of=space_provider,
            server_url=cloud.base_url,
            spaces_manager=spaces_manager,
        )
        yield KbStack(
            service=service,
            manager=manager,
            storage=storage,
            vector_store=vector_store,
            blob_store=blob_store,
            cloud=cloud,
            aux=aux_round if isinstance(aux_round, FakeAuxRound) else FakeAuxRound(),
            account=account,
            account_dir=account_dir,
            app=app,
            spaces=spaces_manager,
            platform_db=platform_db,
        )


async def wait_docs(
    service: KbService,
    kb_id: str,
    doc_ids: list[str],
    *,
    timeout: float = 15.0,
) -> list[dict[str, Any]]:
    """等待官方索引 worker 把指定文档推到终态（文档处理三态终态）。"""
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        current = {doc["doc_id"]: doc for doc in await service.list_docs(kb_id)}
        targets = [current.get(doc_id) for doc_id in doc_ids]
        if all(
            doc is not None and doc["state"] in ("ready", "failed")
            for doc in targets
        ):
            return [doc for doc in targets if doc is not None]
        await asyncio.sleep(0.05)
    raise AssertionError("官方索引未在时限内到达终态")


def write_import_file(tmp_path: Path, name: str, content: str | bytes) -> ImportFile:
    path = tmp_path / name
    if isinstance(content, bytes):
        path.write_bytes(content)
    else:
        path.write_text(content, encoding="utf-8")
    return ImportFile(path=path, filename=name)


__all__ = [
    "ACCOUNT",
    "AUTH",
    "SPACE_ID",
    "FakeAuxRound",
    "KbStack",
    "official_kb_stack",
    "wait_docs",
    "write_import_file",
]
