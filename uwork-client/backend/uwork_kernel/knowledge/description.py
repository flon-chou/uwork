"""知识库简介自动生成（§8.19.2 保留件 7；US-CLI-75）。

库简介为空时，导入成功后按**文档名**（不发送文档正文）经账号级记忆模型走辅助轮
生成一句简介并写回官方 PATCH；已有简介不覆盖；任何失败静默不写、不阻断导入。
零正文：本模块不落文档名与生成结果，只记库标识与异常类名。
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from agentscope.message import Msg, TextBlock

from uwork_kernel.model.custom_store import BYOK_MODEL_PREFIX
from uwork_kernel.turn.auxiliary import AuxiliaryRoundError

LOGGER = logging.getLogger("uwork_kernel.knowledge.description")

# 界面简介上限 200 字（client-ui §知识库用户可见面）
MAX_DESCRIPTION_CHARS = 200
# 只取前若干个文档名，简介概括整库主题不需要全量清单
MAX_FILENAMES = 50
# 文档嵌入轮与简介轮共用并发名额：等文档处理完再开简介轮，避免把嵌入挤掉
_SETTLE_POLL_SECONDS = 3.0
_SETTLE_TIMEOUT_SECONDS = 180.0
# 并发名额被占时重试（预检拒绝属硬失败，重试也不通过则静默不写）
_MAX_ATTEMPTS = 3
_RETRY_DELAY_SECONDS = 5.0

_PROMPT = (
    "下面是一个知识库里的文档名列表：\n{listing}\n\n"
    "请用一句不超过 60 字的中文概括这个知识库收录的内容，"
    "只输出这句话本身，不要解释、不要引号、不要列表。"
)


def _clean(text: str) -> str:
    """取首个非空行、去掉包裹引号并截断到界面简介上限。"""
    for line in text.splitlines():
        candidate = line.strip().strip("「」\"'“”‘’《》")
        if candidate:
            return candidate[:MAX_DESCRIPTION_CHARS]
    return ""


def _text_of(response: Any) -> str:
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


class KbDescriptionGenerator:
    """导入成功后的简介补写；调度即返回，结果与失败都不影响导入。"""

    def __init__(
        self,
        *,
        account_id: str,
        account_models: Any,
        aux_round: Any,
        kb_api: Any,
        storage: Any,
        space_id_of: Any,
    ) -> None:
        self._account_id = account_id
        self._account_models = account_models
        self._aux_round = aux_round
        self._kb_api = kb_api
        self._storage = storage
        self._space_id_of = space_id_of
        self._tasks: set[asyncio.Task[None]] = set()

    def schedule(self, kb_id: str, filenames: list[str]) -> None:
        """导入响应之后异步生成；不等待结果。"""
        if not filenames:
            return
        task = asyncio.create_task(
            self._run(kb_id, filenames), name=f"kb-description:{kb_id}"
        )
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _run(self, kb_id: str, filenames: list[str]) -> None:
        try:
            await self._generate(kb_id, filenames)
        except Exception as exc:  # noqa: BLE001 - 简介生成失败一律静默不写
            LOGGER.debug(
                "知识库简介自动生成跳过（%s）：%s", kb_id, type(exc).__name__
            )

    async def _generate(self, kb_id: str, filenames: list[str]) -> None:
        if not await self._description_empty(kb_id):
            return
        names = await self._library_filenames(kb_id, filenames)
        if not names:
            return
        model, model_id = await self._account_models.resolve_chat_model(stream=False)
        if model_id.startswith(BYOK_MODEL_PREFIX):
            return  # 自定义模型不建辅助轮（免计费轮），简介保持为空
        for attempt in range(_MAX_ATTEMPTS):
            await self._await_settled(kb_id)
            try:
                text = await self._ask(model, model_id, names)
            except AuxiliaryRoundError:
                # 并发名额被占（多为文档嵌入轮在途）：等一会再试，耗尽则静默不写
                if attempt + 1 >= _MAX_ATTEMPTS:
                    return
                await asyncio.sleep(_RETRY_DELAY_SECONDS)
                continue
            if not text:
                return
            if not await self._description_empty(kb_id):
                return  # 生成期间用户已手写简介：不覆盖
            await self._kb_api.update_knowledge_base(kb_id, {"description": text})
            return

    async def _ask(self, model: Any, model_id: str, names: list[str]) -> str:
        """开辅助轮问一次模型并取回清洗后的简介文本。"""
        async with self._aux_round.open(
            space_id=self._space_id_of(), model_id=model_id
        ) as reply_id:
            if hasattr(model, "reply_hint"):
                model.reply_hint = reply_id
            return _clean(_text_of(await model([self._message(names)])))

    async def _await_settled(self, kb_id: str) -> None:
        """等库内文档处理完（ready/error）再开简介轮，避免与嵌入轮抢并发名额。"""
        deadline = time.monotonic() + _SETTLE_TIMEOUT_SECONDS
        while True:
            docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
            pending = [
                doc for doc in docs
                if str(getattr(doc, "status", "")) not in ("ready", "error")
            ]
            if not pending or time.monotonic() >= deadline:
                return
            await asyncio.sleep(_SETTLE_POLL_SECONDS)

    async def _library_filenames(self, kb_id: str, extra: list[str]) -> list[str]:
        """全库文档名（含本次导入）：简介概括整库主题，不只概括刚加的文件。"""
        docs = await self._storage.list_knowledge_documents(self._account_id, kb_id)
        names = [str(doc.data.filename) for doc in docs]
        names.extend(extra)
        return list(dict.fromkeys(names))

    async def _description_empty(self, kb_id: str) -> bool:
        record = await self._storage.get_knowledge_base(self._account_id, kb_id)
        if record is None:
            return False
        return not str(record.data.description or "").strip()

    @staticmethod
    def _message(filenames: list[str]) -> Msg:
        listing = "\n".join(f"- {name}" for name in filenames[:MAX_FILENAMES])
        return Msg(
            name="user",
            role="user",
            content=[TextBlock(text=_PROMPT.format(listing=listing))],
        )


__all__ = ["KbDescriptionGenerator"]
