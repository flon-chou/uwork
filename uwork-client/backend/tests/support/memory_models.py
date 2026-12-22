"""记忆测试用模型替身（官方 ChatModelBase/EmbeddingModelBase 子类，零网络）。"""

from __future__ import annotations

from typing import Any

import pydantic
from agentscope.credential import CredentialBase
from agentscope.embedding import EmbeddingModelBase, EmbeddingResponse
from agentscope.model import ChatModelBase

from uwork_kernel.model.config import MemoryModels


class _EmptyParameters(pydantic.BaseModel):
    pass


class StubChatModel(ChatModelBase):
    reply_hint: str = "unattributed"

    def __init__(self, model: str = "stub-memory-chat") -> None:
        super().__init__(
            credential=CredentialBase(),
            model=model,
            parameters=_EmptyParameters(),
            stream=False,
            max_retries=0,
            retry_delay=0.0,
            context_size=8192,
        )

    async def __call__(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("stub chat model")

    async def _call_api(self, *args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("stub chat model")


class StubEmbeddingModel(EmbeddingModelBase[str]):
    reply_hint: str = "unattributed"

    def __init__(self, model: str = "stub-memory-embedding", dimensions: int = 16) -> None:
        super().__init__(
            credential=CredentialBase(),
            model=model,
            dimensions=dimensions,
            parameters=_EmptyParameters(),
            context_size=8191,
            batch_size=8,
            max_retries=0,
            retry_delay=0.0,
        )
        self.calls = 0

    def _vector(self, text: str) -> list[float]:
        vector = [0.0] * self.dimensions
        for char in text:
            vector[ord(char) % self.dimensions] += 1.0
        norm = sum(value * value for value in vector) ** 0.5 or 1.0
        return [value / norm for value in vector]

    async def _call_api(self, inputs: list[str], **kwargs: Any) -> EmbeddingResponse:
        self.calls += 1
        return EmbeddingResponse(
            embeddings=[self._vector(item) for item in inputs],
        )


def stub_memory_models(
    *, memory_model_id: str = "stub-memory-chat",
    embedding_model_id: str = "stub-memory-embedding",
) -> MemoryModels:
    return MemoryModels(
        chat_model=StubChatModel(memory_model_id),
        embedding_model=StubEmbeddingModel(embedding_model_id),
        memory_model_id=memory_model_id,
        embedding_model_id=embedding_model_id,
    )


async def stub_models_factory() -> MemoryModels:
    return stub_memory_models()
