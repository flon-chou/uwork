"""知识库保留件：本地解析器注册表、文件名净化、b64 进程间载体与导入投影。

M7/M8（§8.19.2）后官方管理器与索引 worker 接管解析/分块/状态机与文档记录；
本模块只保留官方没有而客户端需要的补齐件：源文件落盘前的文件名净化（H-1）、
渲染层经 IPC 传入的 b64 载体物化（物化时点在云嵌入告知确认之后）、
官方本地解析器与分块器注册表，以及导入状态机对外的 ``ImportRun`` 投影。
"""

from __future__ import annotations

import base64
import tempfile
from dataclasses import asdict, dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
from agentscope.rag import (
    ApproxTokenChunker,
    ExcelParser,
    ImageParser,
    PDFParser,
    PPTParser,
    TextParser,
    WordParser,
)

from uwork_kernel.platform.identity import sign_ticket
from uwork_kernel.platform.observability import current_trace_headers

# 官方本地解析器注册表（MVP：无需 OCR 的可解析文本；扫描件走 §3.15 栈内服务）
LOCAL_PARSERS = (
    TextParser(),
    PDFParser(),
    WordParser(),
    ExcelParser(),
    PPTParser(),
    ImageParser(),
)

# 官方分块器集合（create_app knowledge_chunkers）
CHUNKERS = (ApproxTokenChunker,)

IMPORT_STATES = ("pending", "parsing", "chunking", "indexing", "ready", "error")

RAW_DIR = "raw"

MAX_FILENAME_BYTES = 255  # 与制品三防 max_name_bytes 同口径（§3.3.1）


def sanitize_filename(filename: str) -> str:
    """导入文件名净化（H-1：IPC 载体 filename 不可信，物化与上传两处共用）。

    取纯 basename；含 ``/``、``\\``、``..``、控制字符或超 255 字节即拒
    （防绝对路径替换前缀、目录穿越与不可见名落盘，非法即拒不降级改名）。
    """
    if (
        not filename
        or "/" in filename
        or "\\" in filename
        or ".." in filename
        or any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in filename)
        or len(filename.encode("utf-8")) > MAX_FILENAME_BYTES
    ):
        raise ValueError(
            f"非法导入文件名（含路径分隔/穿越/控制字符或超长）：{filename!r}")
    name = Path(filename).name  # 纯 basename（双保险：形态异常同名拒）
    if name != filename or name in (".", ".."):
        raise ValueError(f"非法导入文件名：{filename!r}")
    return name


@dataclass
class ImportFile:
    """一次导入的源文件（filename 用于 media type 路由与展示）。"""

    path: Path
    filename: str


@dataclass
class ImportRun:
    """文档导入状态机投影（官方文档记录投影；失败显式 error）。"""

    doc_id: str
    filename: str
    status: str
    error: str | None = None
    chunks: int = 0
    started_at: float = 0.0
    finished_at: float | None = None


def asdoc(run: ImportRun) -> dict[str, object]:
    return asdict(run)


def materialize_b64(items: list[tuple[str, str]]) -> list[ImportFile]:
    """IPC b64 载体物化为临时文件（preload 白名单通道形制；H-1 名单净化先行）。"""
    staged: list[ImportFile] = []
    for filename, content_b64 in items:
        clean = sanitize_filename(filename)  # H-1：先净化后建临时目录（非法零落盘）
        temp_dir = Path(tempfile.mkdtemp(prefix="uwork-kb-import-"))
        path = temp_dir / clean
        path.write_bytes(base64.b64decode(content_b64))
        staged.append(ImportFile(path=path, filename=clean))
    return staged


def timestamp_of(value: Any) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    if isinstance(value, str) and value:
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return 0.0
    return 0.0


def run_of(row: dict[str, Any]) -> ImportRun:
    """官方文档视图 → ImportRun 投影。"""
    status = str(row.get("status", "pending"))
    updated = timestamp_of(row.get("updated_at"))
    error = row.get("error")
    return ImportRun(
        doc_id=str(row.get("id", "")),
        filename=str(row.get("filename", "")),
        status=status,
        error=error if isinstance(error, str) else None,
        chunks=int(row.get("chunk_count") or 0),
        started_at=timestamp_of(row.get("created_at")),
        finished_at=updated if status in ("ready", "error") else None,
    )


def index_status_of(counts: Any) -> str:
    """库级索引状态投影（任一 error→error；任一在途→indexing；否则 ready）。"""
    if not isinstance(counts, dict):
        return "ready"
    if int(counts.get("error") or 0) > 0:
        return "error"
    in_flight = ("pending", "parsing", "chunking", "indexing")
    if any(int(counts.get(state) or 0) > 0 for state in in_flight):
        return "indexing"
    return "ready"


class OfficialKbError(RuntimeError):
    """官方知识库端点调用失败（保留 HTTP 状态供域错误映射）。"""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _detail_text(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"HTTP {response.status_code}"
    if isinstance(body, dict):
        detail = body.get("detail")
        if isinstance(detail, str):
            return detail
        if isinstance(detail, dict):
            code = detail.get("code")
            message = detail.get("message")
            return str(code or message or f"HTTP {response.status_code}")
    return f"HTTP {response.status_code}"


class OfficialKbApi:
    """官方 ``/knowledge_bases`` 端点的同进程 ASGI 客户端（带 X-User-ID 头）。"""

    def __init__(
        self,
        app: Any,
        account_id: str,
        *,
        secret: bytes | None = None,
        ticket: str | None = None,
    ) -> None:
        if ticket is None and secret is None:
            raise ValueError("OfficialKbApi 需要有效票据或签发密钥")
        self._app = app
        self._account_id = account_id
        self._secret = secret
        self._ticket = ticket

    def _headers(self) -> dict[str, str]:
        headers = {"x-user-id": self._account_id, **current_trace_headers()}
        ticket = self._ticket or (
            sign_ticket(self._secret or b"", self._account_id)
            if self._secret is not None
            else None
        )
        if ticket is not None:
            headers["x-uwork-kernel-ticket"] = ticket
        return headers

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        data: dict[str, str] | None = None,
        files: dict[str, tuple[str, bytes, str]] | None = None,
        expected: tuple[int, ...] = (200,),
    ) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self._app),
                base_url="http://kernel",
                trust_env=False,
                timeout=30,
            ) as client:
                response = await client.request(
                    method,
                    path,
                    params=params,
                    json=json_body,
                    data=data,
                    files=files,
                    headers=self._headers(),
                )
        except httpx.HTTPError as exc:
            raise OfficialKbError(503, "官方知识库调用失败") from exc
        if response.status_code not in expected:
            raise OfficialKbError(response.status_code, _detail_text(response))
        if not response.content:
            return {}
        try:
            body = response.json()
        except ValueError as exc:
            raise OfficialKbError(502, "官方知识库响应非 JSON") from exc
        return body if isinstance(body, dict) else {}

    async def _paged(self, path: str, key: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        page = 1
        while True:
            body = await self._request(
                "GET", path, params={"page": page, "page_size": 128}
            )
            raw = body.get(key)
            batch = (
                [row for row in raw if isinstance(row, dict)]
                if isinstance(raw, list)
                else []
            )
            rows.extend(batch)
            total = body.get("total")
            if not batch or (isinstance(total, int) and len(rows) >= total):
                break
            page += 1
        return rows

    async def list_knowledge_bases(self) -> list[dict[str, Any]]:
        return await self._paged("/knowledge_bases/", "knowledge_bases")

    async def create_knowledge_base(self, payload: dict[str, Any]) -> str:
        body = await self._request(
            "POST", "/knowledge_bases/", json_body=payload, expected=(201,)
        )
        return str(body.get("knowledge_base_id", ""))

    async def delete_knowledge_base(self, knowledge_base_id: str) -> None:
        await self._request(
            "DELETE", f"/knowledge_bases/{knowledge_base_id}", expected=(204,)
        )

    async def list_documents(self, knowledge_base_id: str) -> list[dict[str, Any]]:
        return await self._paged(
            f"/knowledge_bases/{knowledge_base_id}/documents", "documents"
        )

    async def upload_document(
        self,
        knowledge_base_id: str,
        filename: str,
        content: bytes,
        content_type: str | None,
    ) -> dict[str, Any]:
        data = {"content_type": content_type} if content_type else None
        files = {"file": (filename, content, content_type or "application/octet-stream")}
        return await self._request(
            "POST",
            f"/knowledge_bases/{knowledge_base_id}/documents",
            data=data,
            files=files,
            expected=(201,),
        )
