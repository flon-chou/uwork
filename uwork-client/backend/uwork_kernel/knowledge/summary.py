"""文档摘要与库简介自动维护（§8.19.2 保留件 7；US-CLI-208；ADR-040）。

- 文档 ready 后异步生成一句摘要（≤100 字，输入＝文本视图按账号级记忆模型上下文
  窗口推导的截断上限），落本地表 ``business_kb_doc_summary``；
- 库简介（≤200 字）按全部文档摘要汇总并经官方 PATCH 写回库记录 ``description``
  （官方检索工具描述自动消费）；无摘要时清空简介；
- 模型＝账号级记忆模型（对话用途）：平台模型走辅助轮按模型价格计费，自定义模型
  不建轮直接调用；全部知识库一律生成，不按向量模型档位区分；
- 触发＝导入、删文档、删库、重试与缺摘要补齐；串行＋去抖，批量导入在批次收敛后
  重算一次；等库内文档处理完（ready/error）再开轮，避免与文档嵌入轮抢上游并发；
  摘要与简介共用同一辅助轮；预检未决（网络/5xx）按有界退避重试；
- 任何失败静默不写、不阻断操作、不产生错误码；摘要与简介不落运行日志与审计。
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import partial
from typing import Any

from agentscope.message import Msg, TextBlock

from uwork_kernel.knowledge.store import KbLocalStore
from uwork_kernel.knowledge.textview import text_view_text
from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError
from uwork_kernel.turn.ledger import BILLING_PRECHECK_REQUIRED

LOGGER = logging.getLogger("uwork_kernel.knowledge.summary")

DOC_SUMMARY_MAX_CHARS = 100
KB_DESCRIPTION_MAX_CHARS = 200
SUMMARY_INPUT_MAX_CHARS = 8000
CONTEXT_SAFETY_RATIO = 0.5
_MIN_INPUT_CHARS = 64
_SETTLE_POLL_SECONDS = 3.0
_SETTLE_TIMEOUT_SECONDS = 180.0
_SETTLE_RETRY_SECONDS = 5.0
_DEBOUNCE_SECONDS = 0.05
# 辅助轮收口唤醒 outbox 立即投递 close；预检未决（网络/5xx）按有界退避重试兜底。
_RETRY_DELAYS_SECONDS: tuple[float, ...] = (5.0, 10.0, 20.0, 30.0)
_RETRYABLE_ROUND_CODES = frozenset({BILLING_PRECHECK_REQUIRED})

_DOC_PROMPT = (
    "以下是一份文档的内容（可能已截断）：\n<<<\n{content}\n>>>\n\n"
    "请用一句不超过 80 字的中文概括这份文档的主要内容，"
    "只输出这句话本身，不要解释、不要引号、不要列表。"
)
_DESC_PROMPT = (
    "下面是一个知识库中各文档的摘要：\n{listing}\n\n"
    "请用一段不超过 150 字的中文概括这个知识库收录的内容，"
    "只输出这段话本身，不要解释、不要引号、不要列表。"
)


def clean_line(text: str, limit: int) -> str:
    """取首个非空行、去掉包裹引号并截断到上限（摘要/简介共用）。"""
    for line in text.splitlines():
        candidate = line.strip().strip("「」\"'“”‘’《》")
        if candidate:
            return candidate[:limit]
    return ""


def response_text(response: Any) -> str:
    """模型响应文本块拼接（思考块与工具块不计入）。"""
    blocks = getattr(response, "content", None)
    if not isinstance(blocks, list):
        return ""
    parts: list[str] = []
    for block in blocks:
        text = (
            block.get("text")
            if isinstance(block, dict)
            else getattr(block, "text", None)
        )
        if isinstance(text, str):
            parts.append(text)
    return "".join(parts)


def summary_input_limit(context_size: Any) -> int:
    """摘要输入截断上限：记忆模型上下文窗口安全比与固定上限取小（零配置）。"""
    if (
        isinstance(context_size, (int, float))
        and not isinstance(context_size, bool)
        and context_size > 0
    ):
        derived = int(context_size * CONTEXT_SAFETY_RATIO)
        return max(_MIN_INPUT_CHARS, min(SUMMARY_INPUT_MAX_CHARS, derived))
    return SUMMARY_INPUT_MAX_CHARS


def _message(prompt: str) -> Msg:
    return Msg(name="user", role="user", content=[TextBlock(text=prompt)])


class KbSummaryService:
    """文档摘要生成与库简介重算（按库串行＋去抖；失败一律静默）。"""

    def __init__(
        self,
        *,
        account_id: str,
        storage: Any,
        local_store: KbLocalStore,
        blob_store: Any,
        kb_api: Any,
        account_models: Any,
        aux_round: Any,
        space_id_of: Any,
    ) -> None:
        self._account_id = account_id
        self._storage = storage
        self._local_store = local_store
        self._blob_store = blob_store
        self._kb_api = kb_api
        self._account_models = account_models
        self._aux_round = aux_round
        self._space_id_of = space_id_of
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._dirty: set[str] = set()
        self._force: set[str] = set()
        self._cancelled: set[str] = set()

    # —— 调度 ——

    def schedule(self, kb_id: str, *, force: bool = False) -> None:
        """请求一次重算（调度即返回；同库在途时合并为一次尾部重跑）。"""
        self._cancelled.discard(kb_id)
        if force:
            self._force.add(kb_id)
        task = self._tasks.get(kb_id)
        if task is not None and not task.done():
            self._dirty.add(kb_id)
            return
        self._dirty.discard(kb_id)
        task = asyncio.create_task(self._drain(kb_id), name=f"kb-summary:{kb_id}")
        self._tasks[kb_id] = task
        task.add_done_callback(partial(self._on_done, kb_id))

    def cancel(self, kb_id: str) -> None:
        """删库时停止在途任务，防止清理后回写摘要。"""
        self._cancelled.add(kb_id)
        self._dirty.discard(kb_id)
        self._force.discard(kb_id)
        task = self._tasks.pop(kb_id, None)
        if task is not None and not task.done():
            task.cancel()

    def is_pending(self, kb_id: str) -> bool:
        task = self._tasks.get(kb_id)
        return bool(task and not task.done()) or kb_id in self._dirty or kb_id in self._force

    def _on_done(self, kb_id: str, task: asyncio.Task[None]) -> None:
        if self._tasks.get(kb_id) is task:
            self._tasks.pop(kb_id, None)

    async def _drain(self, kb_id: str) -> None:
        await asyncio.sleep(_DEBOUNCE_SECONDS)
        while True:
            self._dirty.discard(kb_id)
            force = kb_id in self._force
            self._force.discard(kb_id)
            pending = False
            try:
                pending = await self._run_once(kb_id, force=force)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - 摘要/简介失败一律静默不写
                LOGGER.debug(
                    "kb.summary_skipped kb_id=%s error_class=%s", kb_id, type(exc).__name__
                )
            if kb_id in self._cancelled:
                break
            if kb_id in self._dirty:
                continue
            if not pending:
                break
            # 等库内文档处理完超时后仍有在途文档：延迟复检，避免大片就绪摘要长期挂起
            await asyncio.sleep(_SETTLE_RETRY_SECONDS)
            self._dirty.add(kb_id)

    # —— 单次运行 ——

    async def _run_once(self, kb_id: str, *, force: bool = False) -> bool:
        if kb_id in self._cancelled:
            return False
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None:
            return False
        await self._await_settled(kb_id)
        if kb_id in self._cancelled:
            return False
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        doc_ids = {str(doc.id) for doc in docs}
        changed = self._prune_orphans(kb_id, doc_ids)
        summaries = self._local_store.list_summaries(kb_id)
        missing = [
            doc
            for doc in docs
            if str(doc.status) == "ready" and not summaries.get(str(doc.id), "").strip()
        ]
        await self._generate_and_describe(kb_id, docs, missing, force=changed or force)
        return any(
            str(getattr(doc, "status", "")) not in ("ready", "error") for doc in docs
        )

    def _prune_orphans(self, kb_id: str, doc_ids: set[str]) -> bool:
        changed = False
        for doc_id in self._local_store.list_summaries(kb_id):
            if doc_id not in doc_ids:
                self._local_store.delete_summary(kb_id, doc_id)
                changed = True
        return changed

    async def _await_settled(self, kb_id: str) -> None:
        """等库内文档处理完（ready/error）再开摘要/简介轮，避免与嵌入轮抢名额。"""
        deadline = time.monotonic() + _SETTLE_TIMEOUT_SECONDS
        while True:
            docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
            pending = [
                doc
                for doc in docs
                if str(getattr(doc, "status", "")) not in ("ready", "error")
            ]
            if not pending or time.monotonic() >= deadline:
                return
            await asyncio.sleep(_SETTLE_POLL_SECONDS)

    # —— 模型调用（平台走辅助轮；自定义模型不建轮直调） ——

    async def _resolve_model(self) -> tuple[Any, str, bool] | None:
        try:
            model, model_id = await self._account_models.resolve_chat_model(stream=False)
        except Exception as exc:  # noqa: BLE001 - 模型未配置/不可用一律静默
            LOGGER.debug("kb.summary_model_unavailable error_class=%s", type(exc).__name__)
            return None
        return model, model_id, not str(model_id).startswith(BYOK_MODEL_PREFIX)

    @asynccontextmanager
    async def _call_scope(
        self, model: Any, model_id: str, is_platform: bool
    ) -> AsyncIterator[None]:
        if not is_platform:
            yield
            return
        async with self._aux_round.open(
            space_id=self._space_id_of(), model_id=model_id
        ) as reply_id:
            if hasattr(model, "reply_hint"):
                model.reply_hint = reply_id
            yield

    # —— 摘要与简介（同一辅助轮内完成） ——

    @staticmethod
    def _summary_lines(docs: list[Any], summaries: dict[str, str]) -> list[str]:
        return [
            f"- {doc.data.filename}：{summaries[str(doc.id)].strip()}"
            for doc in docs
            if summaries.get(str(doc.id), "").strip()
        ]

    async def _generate_and_describe(
        self, kb_id: str, docs: list[Any], missing: list[Any], *, force: bool
    ) -> None:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None or kb_id in self._cancelled:
            return
        current = str(record.data.description or "").strip()
        lines = self._summary_lines(docs, self._local_store.list_summaries(kb_id))
        if not docs:
            # 仅当库内已无文档（全部删除）才清空简介；文档仍在但摘要缺失属生成失败，保持原值
            if current:
                await self._write_description(kb_id, "")
            return
        if not missing and (not lines or (not force and current)):
            return
        resolved = await self._resolve_model()
        if resolved is None:
            return
        model, model_id, is_platform = resolved
        limit = summary_input_limit(getattr(model, "context_size", None))
        prepared = await self._prepare_docs(missing, limit) if missing else []
        if not prepared and (not lines or (not force and current)):
            return
        delays = iter(_RETRY_DELAYS_SECONDS)
        while True:
            try:
                async with self._call_scope(model, model_id, is_platform):
                    wrote = False
                    if prepared:
                        wrote = await self._summarize_docs(kb_id, prepared, model)
                    if wrote:
                        lines = self._summary_lines(
                            docs, self._local_store.list_summaries(kb_id)
                        )
                    if lines and (wrote or force or not current):
                        await self._describe(kb_id, lines, model, limit)
                return
            except AuxiliaryRoundError as exc:
                delay = next(delays, None)
                if exc.code not in _RETRYABLE_ROUND_CODES or delay is None:
                    LOGGER.debug(
                        "kb.summary_round_rejected kb_id=%s error_class=%s",
                        kb_id,
                        type(exc).__name__,
                    )
                    return
                await asyncio.sleep(delay)
            except Exception as exc:  # noqa: BLE001 - 摘要/简介失败一律静默不写
                LOGGER.debug(
                    "kb.summary_failed kb_id=%s error_class=%s", kb_id, type(exc).__name__
                )
                return

    async def _prepare_docs(self, docs: list[Any], limit: int) -> list[tuple[str, str]]:
        """先取文本视图（无文字视图跳过，不报错），无可用文档时不建模型轮。"""
        prepared: list[tuple[str, str]] = []
        for doc in docs:
            content = await self._read_blob(str(doc.data.blob_uri))
            text = await text_view_text(
                content, str(doc.data.filename), doc.data.content_type
            )
            if text is None or not text.strip():
                continue
            prepared.append((str(doc.id), text[:limit]))
        return prepared

    async def _summarize_docs(
        self, kb_id: str, prepared: list[tuple[str, str]], model: Any
    ) -> bool:
        wrote = False
        try:
            for doc_id, text in prepared:
                if kb_id in self._cancelled:
                    break
                response = await model([_message(_DOC_PROMPT.format(content=text))])
                summary = clean_line(response_text(response), DOC_SUMMARY_MAX_CHARS)
                if not summary:
                    continue
                self._local_store.put_summary(kb_id, doc_id, summary)
                wrote = True
        except Exception as exc:  # noqa: BLE001 - 生成失败静默不写，保留已写入摘要
            LOGGER.debug(
                "kb.summary_failed kb_id=%s error_class=%s", kb_id, type(exc).__name__
            )
        return wrote

    async def _read_blob(self, blob_uri: str) -> bytes:
        chunks: list[bytes] = []
        async with self._blob_store.open(blob_uri) as handle:
            while True:
                chunk = await handle.read(1 << 20)
                if not chunk:
                    break
                chunks.append(chunk)
        return b"".join(chunks)

    # —— 库简介 ——

    async def _describe(self, kb_id: str, lines: list[str], model: Any, limit: int) -> None:
        prompt = _DESC_PROMPT.format(listing="\n".join(lines)[:limit])
        try:
            response = await model([_message(prompt)])
        except Exception as exc:  # noqa: BLE001 - 简介失败保持原值
            LOGGER.debug(
                "kb.description_failed kb_id=%s error_class=%s", kb_id, type(exc).__name__
            )
            return
        text = clean_line(response_text(response), KB_DESCRIPTION_MAX_CHARS)
        if text:
            await self._write_description(kb_id, text)

    async def _write_description(self, kb_id: str, description: str) -> None:
        if kb_id in self._cancelled:
            return
        try:
            await self._kb_api.update_knowledge_base(kb_id, {"description": description})
        except Exception as exc:  # noqa: BLE001 - 写回失败静默
            LOGGER.debug(
                "kb.description_write_failed kb_id=%s error_class=%s",
                kb_id,
                type(exc).__name__,
            )


__all__ = [
    "DOC_SUMMARY_MAX_CHARS",
    "KB_DESCRIPTION_MAX_CHARS",
    "KbSummaryService",
    "clean_line",
    "response_text",
    "summary_input_limit",
]
