"""钥匙串桥内核端点（§3.18）：主进程推送/声明状态；票据面由壳层统一注入。"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from uwork_kernel.connector.directory import ConnectorSpec
from uwork_kernel.connector.secrets import (
    ConnectorSecretStore,
    DeclaredDirs,
    OnChanged,
    load_declared_specs,
    push_declared_secrets,
    status_of,
)


class SecretsPayload(BaseModel):
    """主进程推送载荷（全量映射；只含 key_ref→值）。"""

    secrets: dict[str, str] = {}


def build_connector_secrets_router(
    store: ConnectorSecretStore,
    *,
    connector_dirs: DeclaredDirs,
    on_changed: OnChanged | None = None,
    stdio_injectable: bool = False,
) -> APIRouter:
    router = APIRouter()

    @router.put("/v1/connector-secrets", response_model=None)
    @router.post("/v1/connector-secrets", response_model=None)  # 同义：票据通道以 body 判定 POST
    async def push_secrets(payload: SecretsPayload) -> JSONResponse | dict[str, object]:
        result = await push_declared_secrets(store, connector_dirs, payload.secrets, on_changed)
        body: dict[str, object] = {
            "status": "refresh_failed" if result.refresh_failed else "ok",
            "stored": result.stored,
            "assembly": result.assembly,
        }
        # M3：运行时刷新失败（活实例列举/请求头注入）如实回失败——主进程据此保留待补推
        # 标记并退避重试；装配适用性报错（如撤销后缺授权的拒装配）属期望状态，不回失败。
        return JSONResponse(status_code=502, content=body) if result.refresh_failed else body

    @router.get("/v1/connector-secrets")
    def list_declarations() -> dict[str, object]:
        return {
            "connectors": _declaration_rows(
                load_declared_specs(connector_dirs), store, stdio_injectable=stdio_injectable
            )
        }

    return router


def _declaration_rows(
    specs: list[ConnectorSpec], store: ConnectorSecretStore, *, stdio_injectable: bool
) -> list[dict[str, object]]:
    """声明键与状态（只含键名/用途/状态；永不回显值）。"""
    rows: list[dict[str, object]] = []
    for spec in specs:
        metas = {meta.key: meta for meta in spec.credential_keys}
        keys: list[dict[str, object]] = []
        for target, refs in (("env", spec.env_key_refs), ("header", spec.headers_key_refs)):
            for name, key_ref in refs.items():
                key = key_ref.rsplit(":", 1)[-1]
                meta = metas.get(key)
                keys.append({
                    "key": key,
                    "name": name,
                    "description": meta.description if meta else "",
                    "is_required": meta.is_required if meta else True,
                    "is_secret": meta.is_secret if meta else True,
                    "key_ref": key_ref,
                    "target": target,
                    "status": status_of(store, key_ref),
                })
        rows.append({
            "capability_id": spec.capability_id,
            "mcp_type": spec.mcp_type,
            # http 运行时注入；stdio 有间接层时经启动器注入（app 按实现面传参）
            "injectable": spec.mcp_type == "http"
            or not spec.credential_keys
            or stdio_injectable,
            "keys": keys,
        })
    return rows
