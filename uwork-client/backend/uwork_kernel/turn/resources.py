"""工具成功结果的资料适配：内置文件/网页工具与钉版 MCP 标准资源，不猜 stdout。"""

from __future__ import annotations

import hashlib
import json
import mimetypes
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit
from urllib.request import url2pathname

from agentscope.message import DataBlock, TextBlock, URLSource
from agentscope.tool import ToolResponse

from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.platform.path_policy import PathPolicy, canonical_file, file_identity

SENSITIVE_URL_PATTERN = re.compile(
    r"(?i)(token|secret|password|passwd|api[_-]?key|credential|signature)"
)


def display_url(raw: str) -> str | None:
    """展示与打开共用地址：仅 http/https、不携凭据；查询与片段保留供打开，敏感词不出。"""
    try:
        parts = urlsplit(raw)
        if parts.scheme not in ("https", "http") or not parts.hostname:
            return None
        if parts.username or parts.password:
            return None
        target = f"{parts.path}?{parts.query}#{parts.fragment}"
        if SENSITIVE_URL_PATTERN.search(target):
            return None
        port = parts.port
        host = parts.hostname.lower()
        if ":" in host:
            host = f"[{host}]"
        netloc = (
            host if port in (None, 443 if parts.scheme == "https" else 80) else f"{host}:{port}"
        )
        return urlunsplit(
            (parts.scheme, netloc, parts.path or "/", parts.query, parts.fragment)
        )
    except ValueError:
        return None


def json_documents(text: str) -> list[dict[str, Any]]:
    """只解析完整的连续 JSON 对象流，拒绝文字前后缀和代码围栏。"""
    decoder = json.JSONDecoder()
    documents = []
    try:
        rest = text.strip()
        while rest:
            value, end = decoder.raw_decode(rest)
            if not isinstance(value, dict):
                return []
            documents.append(value)
            rest = rest[end:].strip()
    except ValueError:
        return []
    return documents


class MonitorResources:
    def __init__(
        self,
        account_id: str,
        db_path: Path,
        session_id: str,
        spaces: Any,
        workspace_id: str | None = None,
    ) -> None:
        self.account, self.session, self.spaces = account_id, session_id, spaces
        self.workspace_id = workspace_id
        self.store = AttachmentStore(db_path)

    def provided(self, ids: list[str], message_id: str, reply_id: str) -> list[dict[str, Any]]:
        resources = []
        for aid in ids:
            row = self.store.get(self.account, aid)
            if (
                row is None
                or row.owner_type != "session"
                or row.owner_id != self.session
                or row.registration_origin != "upload"
            ):
                continue
            resources.append(
                {
                    "resource_id": "source_" + aid,
                    "role": "source",
                    "origin": "upload",
                    "attachment_id": aid,
                    "title": row.name,
                    "entry_kind": "file",
                    "evidence": [
                        {
                            "reply_id": reply_id,
                            "message_id": message_id,
                            "fact": "provided",
                            "state": "succeeded",
                        }
                    ],
                }
            )
        return resources

    def collect(
        self,
        name: str,
        arguments: dict[str, Any],
        result: ToolResponse,
        reply_id: str,
        call_id: str,
        *,
        existed: bool | None = None,
    ) -> list[dict[str, Any]]:
        if str(result.state) != "success":
            return []
        resources: list[dict[str, Any]] = []
        if name == "read_attachment":
            aid = arguments.get("attachment_id")
            row = self.store.get(self.account, str(aid))
            if row and row.owner_id == self.session and arguments.get("action") in ("text", "data"):
                resources.append(
                    self._file(
                        row.real_path, "source", "file_read", "read", reply_id, call_id, "file"
                    )
                )
        elif name in ("Read", "Write", "Edit"):
            path = arguments.get("file_path")
            if isinstance(path, str):
                role = "source" if name == "Read" else "output"
                action = (
                    "read"
                    if role == "source"
                    else "modify"
                    if name == "Edit" or existed
                    else "write"
                )
                resources.append(
                    self._file(
                        path,
                        role,
                        "file_read" if role == "source" else "tool_output",
                        action,
                        reply_id,
                        call_id,
                        "file",
                    )
                )
        elif name == "WebFetch":
            metadata = result.metadata if isinstance(result.metadata, dict) else {}
            raw_url = metadata.get("url")
            if isinstance(raw_url, str):
                resources.append(
                    self._website(
                        raw_url, metadata.get("title"), reply_id, call_id
                    )
                )
        elif name.startswith("mcp__"):
            for block in result.content:
                if isinstance(block, TextBlock):
                    for doc in json_documents(block.text):
                        # 官方 EmbeddedResource 的完整正文记录，不接受只有 uri 的搜索候选。
                        if not isinstance(doc.get("uri"), str) or not isinstance(
                            doc.get("text"), str
                        ):
                            continue
                        resources.append(
                            self._website(doc["uri"], None, reply_id, call_id)
                        )
                elif isinstance(block, DataBlock) and isinstance(block.source, URLSource):
                    uri = urlsplit(str(block.source.url))
                    if (
                        uri.scheme == "file"
                        and uri.netloc in ("", "localhost")
                        and not uri.query
                        and not uri.fragment
                    ):
                        kind = (
                            "directory" if block.source.media_type == "inode/directory" else "file"
                        )
                        resources.append(
                            self._file(
                                url2pathname(uri.path),
                                "output",
                                "tool_output",
                                "return",
                                reply_id,
                                call_id,
                                kind,
                            )
                        )
        return [resource for resource in resources if resource]

    def _website(
        self,
        raw_url: str,
        raw_title: Any,
        reply_id: str,
        call_id: str,
    ) -> dict[str, Any]:
        """网页来源记录（内置 WebFetch 与连接器 EmbeddedResource 共用口径）。"""
        try:
            parts = urlsplit(raw_url)
        except ValueError:
            return {}
        if parts.scheme not in ("http", "https") or not parts.hostname:
            return {}
        title = raw_title.strip() if isinstance(raw_title, str) else ""
        title = title[:200] if title else (parts.hostname or "网页来源")
        resource: dict[str, Any] = {
            "resource_id": "source_" + hashlib.sha256(raw_url.encode()).hexdigest()[:24],
            "role": "source",
            "origin": "web_fetch",
            "title": title,
            "entry_kind": "website",
            "evidence": [self._evidence(reply_id, call_id, "read")],
        }
        url = display_url(raw_url)
        if url is not None:
            resource["url"] = url
            resource["resource_id"] = (
                "source_" + hashlib.sha256(url.encode()).hexdigest()[:24]
            )
        return resource

    def _file(
        self, path: str, role: str, origin: str, action: str, reply_id: str, call_id: str, kind: str
    ) -> dict[str, Any]:
        inputs = self.spaces.policy_inputs(self.workspace_id) if self.workspace_id else None
        if inputs is None:
            return {}
        root, folders = inputs
        policy = PathPolicy(execution_root=root, folder_paths=[str(p) for p in folders])
        target = Path(path) if Path(path).is_absolute() else root / path
        try:
            canonical = canonical_file(str(target))
            if policy.classify(canonical.real_path, operation="monitor").behavior.name != "ALLOW":
                return {}
            if not (canonical.is_directory if kind == "directory" else canonical.is_regular):
                return {}
            row, _ = self.store.register(
                self.account,
                "session",
                self.session,
                real_path=canonical.real_path,
                device_id=str(canonical.stat.st_dev),
                file_identity=file_identity(
                    canonical.real_path, str(canonical.stat.st_dev), canonical.stat
                ),
                name=Path(canonical.real_path).name,
                size=0 if kind == "directory" else canonical.size,
                mime="inode/directory"
                if kind == "directory"
                else mimetypes.guess_type(path)[0] or "application/octet-stream",
                status="ready",
                availability="available",
                registration_origin="tool",
                entry_kind=kind,
            )
        except OSError:
            return {}
        self.store.add_ref(
            self.account, row.attachment_id, source_message_id=reply_id, source_block_id=call_id
        )
        identity = hashlib.sha256(canonical.real_path.encode()).hexdigest()[:24]
        return {
            "resource_id": role + "_" + identity,
            "role": role,
            "origin": origin,
            "attachment_id": row.attachment_id,
            "entry_kind": kind,
            "title": row.name,
            "change": action,
            "evidence": [self._evidence(reply_id, call_id, action)],
        }

    @staticmethod
    def _evidence(reply_id: str, call_id: str, action: str) -> dict[str, str]:
        return {"reply_id": reply_id, "tool_call_id": call_id, "fact": action, "state": "succeeded"}


def merge_resources(monitor: dict[str, Any], resources: list[dict[str, Any]]) -> None:
    for incoming in resources:
        old = next(
            (
                item
                for item in monitor["resources"]
                if item["resource_id"] == incoming["resource_id"]
            ),
            None,
        )
        if old is None:
            monitor["resources"].append(incoming)
            continue
        evidence = old["evidence"]
        for fact in incoming["evidence"]:
            if fact not in evidence:
                evidence.append(fact)
        old.update({**incoming, "evidence": evidence})
