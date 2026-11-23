"""知识库导入管线（T-c07；US-CLI-75；§8.12；自 kb_service.py 拆出——
单文件上限拆分，随泳道 c）。

- 官方管线状态机 ``pending→parsing→chunking→indexing→ready/error``；
  失败显式置 ``error``＋原因（不静默）；异步不阻塞调用方。
- 本地 Parser 解析阶段零外发（仅官方本地解析器；外发只发生在云嵌入
  索引阶段——Q-7：云嵌入经模型网关）。
- 云嵌入告知（US-CLI-75 边界）：``disclosure`` 分别明示外发片段/目标
  服务/费用；确认门槛由服务层 ``KB_DISCLOSURE_REQUIRED`` 把守。
- 源文件先落 ``raw/``（删索引可留原件；索引可重建）。
- filename 净化（H-1）：``sanitize_filename`` 统一 raw/ 与 b64 物化两处落盘，
  物化时点在云嵌入告知确认之后（kb_service 端点先过确认门）。
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import secrets
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from agentscope.rag import (
    ApproxTokenChunker,
    ExcelParser,
    ImageParser,
    PDFParser,
    PPTParser,
    TextParser,
    WordParser,
)

# 官方本地解析器注册表（MVP：无需 OCR 的可解析文本；扫描件走 §3.15 栈内服务）
LOCAL_PARSERS = (
    TextParser(),
    PDFParser(),
    WordParser(),
    ExcelParser(),
    PPTParser(),
    ImageParser(),
)

IMPORT_STATES = ("pending", "parsing", "chunking", "indexing", "ready", "error")

RAW_DIR = "raw"

MAX_FILENAME_BYTES = 255  # 与制品三防 max_name_bytes 同口径（§3.3.1）


def sanitize_filename(filename: str) -> str:
    """导入文件名净化（H-1：IPC 载体 filename 不可信，两处落盘点共用）。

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
    """文档导入状态机投影（官方管线状态；异步推进，失败显式 error）。"""

    doc_id: str
    filename: str
    status: str
    error: str | None = None
    chunks: int = 0
    started_at: float = 0.0
    finished_at: float | None = None


@dataclass(frozen=True)
class ImportTarget:
    """一轮导入的目标库视图（manifest 的管线消费字段子集）。"""

    kb_id: str
    name: str
    collection: str
    embedding_model: str
    dimensions: int


def asdoc(run: ImportRun) -> dict[str, Any]:
    return asdict(run)


class ImportPipeline:
    """导入管线编排：落盘暂存（stage）＋状态机推进（run）。"""

    def __init__(
        self,
        registry: Any,
        kb_dir_of: Callable[[str], Path],
        read_docs: Callable[[str], dict[str, ImportRun]],
        write_docs: Callable[[Path, dict[str, ImportRun]], None],
    ) -> None:
        self._registry = registry
        self._kb_dir_of = kb_dir_of
        self._read_docs = read_docs
        self._write_docs = write_docs

    def stage(self, kb_id: str, files: list[ImportFile]) -> list[ImportRun]:
        """组 ImportRun＋状态入 docs（pending）＋源文件落 raw/。"""
        kb_dir = self._kb_dir_of(kb_id)
        docs = self._read_docs(kb_id)
        runs: list[ImportRun] = []
        for file in files:
            clean = sanitize_filename(file.filename)  # H-1：raw/ 落盘名净化
            doc_id = secrets.token_hex(8)
            run = ImportRun(
                doc_id=doc_id,
                filename=clean,
                status="pending",
                started_at=time.time(),
            )
            docs[doc_id] = run
            runs.append(run)
        self._write_docs(kb_dir, docs)
        for file, run in zip(files, runs, strict=True):
            target = kb_dir / RAW_DIR / f"{run.doc_id}_{file.filename}"
            target.write_bytes(Path(file.path).read_bytes())
        return runs

    def disclosure(self, target: ImportTarget, files: list[ImportFile]) -> dict[str, Any]:
        """云嵌入告知（分别明示外发片段/目标服务/费用口径）。"""
        return {
            "outbound": "文档分块文本片段与后续检索查询文本",
            "target_service": (
                f"云嵌入服务（模型 {target.embedding_model}，经模型网关）"
            ),
            "cost": "嵌入调用按 token 计费、独立计费项单列（经网关计量）",
            "file_count": len(files),
            "requires_confirmation": True,
        }

    async def run(self, target: ImportTarget, runs: list[ImportRun]) -> None:
        """官方管线：本地解析（零外发）→分块→云嵌入索引（外发阶段）。"""
        kb_id = target.kb_id
        kb_dir = self._kb_dir_of(kb_id)
        for run in runs:
            try:
                docs = self._read_docs(kb_id)
                run = docs[run.doc_id]
                raw_path = kb_dir / RAW_DIR / f"{run.doc_id}_{run.filename}"
                run.status = "parsing"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                sections = await self.parse(raw_path, run.filename)
                run.status = "chunking"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                chunks = await ApproxTokenChunker().chunk(sections)
                run.status = "indexing"
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                handle = await self._registry.acquire(
                    kb_id,
                    name=target.name,
                    description=f"本地知识库 {target.name}",
                    collection=target.collection,
                    embedding_model_id=target.embedding_model,
                    dimensions=target.dimensions,
                )
                await handle.insert_document(
                    chunks,
                    document_id=run.doc_id,
                    document_metadata={
                        "filename": run.filename,
                        "kb_id": kb_id,
                    },
                )
                run.status = "ready"
                run.chunks = len(chunks)
                run.finished_at = time.time()
                docs[run.doc_id] = run
                self._write_docs(kb_dir, docs)
                self._registry.release(kb_id)
            except Exception as exc:  # 显式置 error＋原因（不静默）
                docs = self._read_docs(kb_id)
                failed = docs.get(run.doc_id)
                if failed is not None:
                    failed.status = "error"
                    failed.error = f"{type(exc).__name__}: {exc}"
                    failed.finished_at = time.time()
                    docs[run.doc_id] = failed
                    self._write_docs(kb_dir, docs)

    async def parse(self, raw_path: Path, filename: str) -> list[Any]:
        """本地解析（按 media type 路由官方解析器；不支持类型显式报错）。"""
        media_type = mimetypes.guess_type(filename)[0] or "text/plain"
        for parser in LOCAL_PARSERS:
            if media_type in parser.supported_media_types:
                if isinstance(parser, TextParser):
                    return await parser.parse(raw_path.read_bytes(), filename)
                return await parser.parse(str(raw_path), filename)
        raise ValueError(f"不支持的文件类型：{filename}（{media_type}）")

    def spawn(self, target: ImportTarget, runs: list[ImportRun]) -> None:
        """异步派发管线（不阻塞调用方）。"""
        asyncio.create_task(self.run(target, runs))


DOCS_FILE = "docs.json"


def read_docs(kb_dir: Path) -> dict[str, ImportRun]:
    """docs.json 读取（导入状态机持久化；按 kb_dir 定位）。"""
    data = json.loads((kb_dir / DOCS_FILE).read_text(encoding="utf-8"))
    return {doc_id: ImportRun(**row) for doc_id, row in data.items()}


def write_docs(kb_dir: Path, docs: dict[str, ImportRun]) -> None:
    """docs.json 写入（ensure_ascii=False＋缩进 1，与 manifest 同形制）。"""
    payload = {doc_id: asdoc(run) for doc_id, run in docs.items()}
    (kb_dir / DOCS_FILE).write_text(
        json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8"
    )


def index_status_of(docs: dict[str, Any]) -> str:
    """库级索引状态投影（任一 error→error；任一在途→indexing；否则 ready）。"""
    states = [row.get("status") for row in docs.values()]
    if "error" in states:
        return "error"
    if any(state in ("pending", "parsing", "chunking", "indexing") for state in states):
        return "indexing"
    return "ready"


def materialize_b64(items: list[tuple[str, str]]) -> list[ImportFile]:
    """IPC b64 载体物化为临时文件（preload 白名单通道形制；H-1 名单净化先行）。"""
    import base64
    import tempfile

    staged: list[ImportFile] = []
    for filename, content_b64 in items:
        clean = sanitize_filename(filename)  # H-1：先净化后建临时目录（非法零落盘）
        temp_dir = Path(tempfile.mkdtemp(prefix="uwork-kb-import-"))
        path = temp_dir / clean
        path.write_bytes(base64.b64decode(content_b64))
        staged.append(ImportFile(path=path, filename=clean))
    return staged


def raw_files_of(kb_dir: Path) -> list[ImportFile]:
    """raw/ 源文件枚举（重建派生态的导入源；文件名去 doc_id 前缀还原）。"""
    raw_dir = kb_dir / RAW_DIR
    if not raw_dir.exists():
        return []
    return [
        ImportFile(
            path=raw_path,
            filename=(
                raw_path.name.split("_", 1)[1]
                if "_" in raw_path.name
                else raw_path.name
            ),
        )
        for raw_path in sorted(raw_dir.iterdir())
    ]
