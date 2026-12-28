"""账号运行时聊天域路由装配（api/chat.py 与状态推送的单一接线点）。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import FastAPI

from uwork_kernel.api.chat import build_chat_router
from uwork_kernel.api.session_lookup import build_session_lookup_router
from uwork_kernel.api.session_status import build_session_status_router
from uwork_kernel.model.custom_store import CustomModelSecretStore
from uwork_kernel.model.resolver import ModelConfigResolver
from uwork_kernel.session.status_stream import SessionStatusHub


def register_account_chat_routes(
    app: FastAPI,
    *,
    account_id: str,
    account_dir: Path,
    official: Any,
    spaces: Any,
    custom_store: Any,
    custom_secrets: CustomModelSecretStore,
    server_url: str,
    cloud: Any = None,
    close: Any = None,
    storage: Any = None,
    bus: Any = None,
    references: Any = None,
    preheat: Any = None,
    hooks: Any = None,
) -> SessionStatusHub:
    """构造状态通道与会话路由；侧栏种子与推送共用同一修订号轴。"""
    hub = SessionStatusHub(
        account_id=account_id,
        db_path=account_dir / "platform.db",
        official=official,
        spaces=spaces,
    )
    app.include_router(build_session_status_router(hub))
    app.include_router(build_session_lookup_router(
        account_id=account_id,
        db_path=account_dir / "platform.db",
        official=official,
    ))
    app.include_router(
        build_chat_router(
            account_id=account_id,
            db_path=account_dir / "platform.db",
            official=official,
            spaces=spaces,
            models=ModelConfigResolver(custom_store, custom_secrets, server_url=server_url),
            cloud=cloud,
            close=close,
            storage=storage,
            bus=bus,
            references=references,
            preheat=preheat,
            hooks=hooks,
            status_hub=hub,
        )
    )
    return hub