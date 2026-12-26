"""决策模型子类（§6.5.8、§9.12、ADR-044）。

复用官方 ``agentscope.classifier.ClassifierModelBase`` 与题型/答案/响应/用量抽象：
- ``GatewayDecisionClassifierModel``：经 UWork 网关统一决策出口（``/decisions``）调用，
  逐调用带轮归属头；平台模型按输入 token 计费（``source=decision``）。
- ``CustomDecisionClassifierModel``：自定义/内网 System One 端点本机直连，不收费、不建轮。

超时为场景调用代码常量（2s）；响应解析只接受官方答案类型，不落日志正文。
"""

from __future__ import annotations

import ipaddress
import os
from collections.abc import Mapping
from time import perf_counter
from typing import Any
from urllib.parse import urlsplit

import httpx
from agentscope.classifier import (
    BinaryAnswer,
    BinaryQuestion,
    ChoiceAnswer,
    ChoiceQuestion,
    ClassifierAnswer,
    ClassifierModelBase,
    ClassifierQuestion,
    ClassifierResponse,
    ClassifierUsage,
    RefusalAnswer,
    ScoreAnswer,
    ScoreQuestion,
)
from agentscope.credential import TypeSafeCredential
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.model.gateway import GatewayCredential, gateway_headers
from uwork_kernel.platform import runtime_auth as auth
from uwork_kernel.platform.assembly_timing import mark_assembly
from uwork_kernel.platform.path_policy import system_resolve
from uwork_kernel.platform.runtime_auth import (
    GATEWAY_TOKEN_PLACEHOLDER,
    KERNEL_AUTH_UNAVAILABLE,
)

DECISION_CALL_TIMEOUT_SECONDS = 2.0
_PRIVATE_NETWORK_ENV = "UWORK_BYOK_ALLOW_PRIVATE_NETWORK"
_METADATA_HOSTS = frozenset(
    {"metadata.google.internal", "metadata.google", "metadata.azure.com"}
)


def _allow_private_network() -> bool:
    return os.environ.get(_PRIVATE_NETWORK_ENV, "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }


def _validate_custom_endpoint(url: str) -> None:
    """自定义决策端点校验：仅 http(s) 完整地址；私网/回环/元数据按 BYOK 私网策略。"""
    if not isinstance(url, str) or not url.strip() or any(
        ord(char) < 0x20 or ord(char) == 0x7F for char in url
    ):
        raise ValueError("自定义决策模型地址格式无效")
    parts = urlsplit(url.strip())
    if (
        parts.scheme not in ("http", "https")
        or not parts.hostname
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
    ):
        raise ValueError("自定义决策模型地址格式无效")
    host = parts.hostname.lower().rstrip(".")
    if host in _METADATA_HOSTS or host == "localhost" or host.endswith(".localhost"):
        raise ValueError("自定义决策模型地址不允许指向云元数据或本机")
    if _allow_private_network():
        return
    try:
        addresses = system_resolve(host)
    except OSError as exc:
        raise ValueError("自定义决策模型地址无法解析") from exc
    if not addresses:
        raise ValueError("自定义决策模型地址无法解析")
    for raw in addresses:
        try:
            address = ipaddress.ip_address(raw.split("%", 1)[0])
        except ValueError as exc:
            raise ValueError("自定义决策模型地址解析结果无效") from exc
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
            address = address.ipv4_mapped
        if (
            address.is_private
            or address.is_loopback
            or address.is_link_local
            or address.is_multicast
            or address.is_reserved
            or address.is_unspecified
        ):
            raise ValueError("自定义决策模型地址不允许指向内网或本机")


def _serialize_question(question: ClassifierQuestion) -> dict[str, Any]:
    if isinstance(question, BinaryQuestion):
        payload: dict[str, Any] = {"type": "noul"}
        if question.instructions is not None:
            payload["instructions"] = question.instructions
        if question.criteria is not None:
            criteria = question.criteria.model_dump(exclude_none=True)
            if criteria:
                payload["criteria"] = criteria
        return payload
    if isinstance(question, ChoiceQuestion):
        payload = {"type": "choice", "criteria": dict(question.criteria)}
        if question.instructions is not None:
            payload["instructions"] = question.instructions
        return payload
    if isinstance(question, ScoreQuestion):
        payload = {"type": "score", "criteria": list(question.criteria)}
        if question.instructions is not None:
            payload["instructions"] = question.instructions
        return payload
    raise ValueError(f"不支持的决策题型：{type(question).__name__}")


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value)


def _choice_answer(raw: dict[str, Any]) -> ChoiceAnswer:
    probabilities: dict[str, float] = {}
    raw_probabilities = raw.get("probabilities")
    if isinstance(raw_probabilities, Mapping):
        for key, value in raw_probabilities.items():
            number = _number(value)
            if number is not None:
                probabilities[str(key)] = number
    raw_choice = raw.get("choice")
    choice = raw_choice if isinstance(raw_choice, str) and raw_choice else next(
        iter(probabilities), ""
    )
    confidence = _number(raw.get("confidence"))
    if confidence is None:
        confidence = probabilities.get(choice, 0.0)
    return ChoiceAnswer(
        choice=choice, confidence=confidence, probabilities=probabilities
    )


def _score_answer(raw: dict[str, Any]) -> ScoreAnswer:
    probabilities: dict[int, float] = {}
    raw_probabilities = raw.get("probabilities")
    if isinstance(raw_probabilities, Mapping):
        for key, value in raw_probabilities.items():
            number = _number(value)
            if number is None:
                continue
            probabilities[int(str(key))] = number
    legend: dict[int, Any] = {}
    raw_legend = raw.get("legend")
    if isinstance(raw_legend, Mapping):
        for key, value in raw_legend.items():
            legend[int(str(key))] = value
    score = _number(raw.get("score"))
    if score is None:
        score = sum(level * probability for level, probability in probabilities.items())
    confidence = _number(raw.get("confidence")) or 0.0
    return ScoreAnswer(
        score=score,
        confidence=confidence,
        legend=legend,
        probabilities=probabilities,
    )


def _decode_answer(question: ClassifierQuestion, answer: Any) -> ClassifierAnswer:
    if not isinstance(answer, Mapping):
        raise ValueError("决策答案必须是对象")
    raw = dict(answer)
    kind = raw.get("type")
    if not isinstance(kind, str) or not kind:
        kind = {"binary": "noul", "choice": "choice", "score": "score"}.get(
            question.type, ""
        )
    if kind in ("noul", "binary", "binary_answer"):
        probability = _number(raw.get("noul", raw.get("probability")))
        if probability is None:
            raise ValueError("决策答案缺少概率")
        return BinaryAnswer(probability=probability)
    if kind == "choice":
        return _choice_answer(raw)
    if kind == "score":
        return _score_answer(raw)
    if kind in ("refusal", "refusal_answer"):
        return RefusalAnswer()
    raise ValueError(f"不支持的决策答案类型：{kind}")


def _decode_response(
    body: Any,
    fallback_model: str,
    questions: Mapping[str, ClassifierQuestion],
    elapsed: float,
) -> ClassifierResponse:
    if not isinstance(body, dict):
        raise ValueError("决策响应必须是 JSON 对象")
    answers = body.get("answers")
    if not isinstance(answers, dict):
        raise ValueError("决策响应缺少 answers")
    content: dict[str, ClassifierAnswer] = {}
    for name, question in questions.items():
        if name not in answers:
            raise ValueError(f"决策响应缺少题目答案：{name}")
        content[name] = _decode_answer(question, answers[name])
    input_tokens: int | None = None
    raw_usage = body.get("usage")
    if isinstance(raw_usage, dict):
        raw_input = raw_usage.get("input_tokens")
        if isinstance(raw_input, int) and not isinstance(raw_input, bool):
            input_tokens = raw_input
    model_name = body.get("model")
    model = model_name if isinstance(model_name, str) and model_name else fallback_model
    return ClassifierResponse(
        model=model,
        content=content,
        usage=ClassifierUsage(
            input_tokens=input_tokens, output_tokens=0, time=elapsed
        ),
    )


def _decision_payload(
    model: str,
    state: Any,
    questions: Mapping[str, ClassifierQuestion],
) -> dict[str, Any]:
    return {
        "model": model,
        "state": state,
        "questions": {
            name: _serialize_question(question)
            for name, question in questions.items()
        },
    }


async def _post_decision(
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
) -> Any:
    async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
        response = await client.post(url, json=payload, headers=headers)
    if response.status_code != 200:
        raise RuntimeError(f"决策调用失败（HTTP {response.status_code}）")
    try:
        return response.json()
    except Exception as exc:
        raise ValueError("决策响应非 JSON") from exc


class GatewayDecisionClassifierModel(ClassifierModelBase):
    """平台决策模型网关子类：走统一决策出口，逐调用带轮归属头。"""

    class Parameters(ClassifierModelBase.Parameters):
        """Provider-specific classifier parameters."""

    reply_hint: str = "unattributed"

    def __init__(
        self,
        *,
        credential: GatewayCredential,
        model: str,
        reply_hint: str = "unattributed",
        timeout: float = DECISION_CALL_TIMEOUT_SECONDS,
    ) -> None:
        mark_assembly("model")
        if credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER:
            token = auth.current.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={
                        "code": KERNEL_AUTH_UNAVAILABLE,
                        "message": "内核未持有网关令牌",
                    },
                )
            credential = credential.model_copy(update={"api_key": SecretStr(token)})
        super().__init__(credential, model, None)
        self._gateway_credential = credential
        self._timeout = timeout
        self.reply_hint = reply_hint

    async def __call__(
        self,
        state: str | dict[str, Any],
        questions: Mapping[str, ClassifierQuestion],
        **kwargs: Any,
    ) -> ClassifierResponse:
        del kwargs
        started = perf_counter()
        token = self._gateway_credential.api_key.get_secret_value()
        base_url = str(self._gateway_credential.base_url or "").rstrip("/")
        headers = {
            "Authorization": f"Bearer {token}",
            **gateway_headers(self.reply_hint),
        }
        payload = _decision_payload(self.model, state, questions)
        body = await _post_decision(
            f"{base_url}/decisions", headers, payload, self._timeout
        )
        return _decode_response(
            body, self.model, questions, perf_counter() - started
        )


class CustomDecisionClassifierModel(ClassifierModelBase):
    """自定义/内网决策模型：完整 System One 端点本机直连，不收费、不建轮。"""

    class Parameters(ClassifierModelBase.Parameters):
        """Provider-specific classifier parameters."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = DECISION_CALL_TIMEOUT_SECONDS,
    ) -> None:
        mark_assembly("model")
        _validate_custom_endpoint(base_url)
        self._endpoint = base_url
        self._api_key = api_key
        self._timeout = timeout
        super().__init__(
            TypeSafeCredential(api_key=SecretStr(api_key), base_url=base_url),
            model,
            None,
        )

    async def __call__(
        self,
        state: str | dict[str, Any],
        questions: Mapping[str, ClassifierQuestion],
        **kwargs: Any,
    ) -> ClassifierResponse:
        del kwargs
        started = perf_counter()
        headers = {
            "Authorization": f"Bearer {self._api_key}",
            "Content-Type": "application/json",
        }
        payload = _decision_payload(self.model, state, questions)
        body = await _post_decision(
            self._endpoint, headers, payload, self._timeout
        )
        return _decode_response(
            body, self.model, questions, perf_counter() - started
        )
