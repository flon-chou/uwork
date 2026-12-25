"""设备环境事实判据（ADR-041 / US-CLI-209；§4.12 环境事实）。

- 时区只接受可解析的 IANA 名；未知时区不得回落官方默认 UTC；
- 所在地取数失败、非 200 或不可解析即缺省，且不保留陈旧值；
- TTL 内不重复取数；无登录令牌或未配置服务地址时不发请求。
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from uwork_kernel.platform import environment, runtime_auth
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


class _Clock:
    """可控时钟：让 TTL 到期与陈旧值场景可确定复现。"""

    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture(autouse=True)
def _state(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[environment.EnvironmentState, _Clock]:
    clock = _Clock()
    state = environment.EnvironmentState(clock=clock)
    state.configure("http://cloud.test")
    monkeypatch.setattr(environment, "current", state)
    monkeypatch.setattr(
        runtime_auth, "current", RuntimeAuthState("login-token", "gw-token")
    )
    return state, clock


def _transport(
    calls: list[str],
    *,
    status: int = 200,
    payload: Any = None,
    error: Exception | None = None,
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if error is not None:
            raise error
        return httpx.Response(status, json=payload)

    return httpx.MockTransport(handler)


def test_timezone_only_accepts_resolvable_iana_names(
    _state: tuple[environment.EnvironmentState, _Clock],
) -> None:
    state, _ = _state
    assert state.set_timezone("Asia/Shanghai") == "Asia/Shanghai"
    with pytest.raises(environment.EnvironmentInvalid):
        state.set_timezone("Mars/Phobos")
    with pytest.raises(environment.EnvironmentInvalid):
        state.set_timezone("")
    assert state.snapshot().timezone == "Asia/Shanghai"


def test_injection_config_disabled_without_timezone(
    _state: tuple[environment.EnvironmentState, _Clock],
) -> None:
    config = environment.build_injection_config()

    assert config.inject_runtime_state is False  # 不回落官方默认 UTC


def test_injection_config_carries_timezone_and_optional_location(
    _state: tuple[environment.EnvironmentState, _Clock],
) -> None:
    state, _ = _state
    state.set_timezone("Asia/Shanghai")
    assert environment.build_injection_config().extra_fields == {}

    state.remember(
        "中国·浙江省·杭州市（按网络 IP 粗略推断，可能与实际不符；需要精确位置时请向用户确认）"
    )
    config = environment.build_injection_config()

    assert config.timezone == "Asia/Shanghai"
    assert config.inject_runtime_state is True
    assert set(config.extra_fields) == {"location"}


async def test_refresh_fetches_once_within_ttl(
    _state: tuple[environment.EnvironmentState, _Clock],
) -> None:
    state, clock = _state
    calls: list[str] = []
    transport = _transport(
        calls,
        payload={"location": {"country": "中国", "province": "浙江省", "city": "杭州市"}},
    )

    await environment.refresh_if_stale(transport)
    text = state.snapshot().location
    await environment.refresh_if_stale(transport)
    assert calls == ["/api/v1/me/environment"]  # TTL 内不重复取数

    clock.now += environment.LOCATION_TTL_SECONDS
    await environment.refresh_if_stale(transport)
    assert len(calls) == 2  # TTL 到期后重新取数

    assert text is not None
    assert text.startswith("中国·浙江省·杭州市")
    assert "需要精确位置时请向用户确认" in text


async def test_refresh_drops_location_on_failure_or_blank(
    _state: tuple[environment.EnvironmentState, _Clock],
) -> None:
    state, clock = _state
    cases = (
        _transport([], status=500),
        _transport([], payload={"location": None}),
        _transport([], payload={"location": {"country": "", "province": "", "city": ""}}),
        _transport([], error=httpx.ConnectError("boom")),
    )
    for transport in cases:
        state.remember("旧城市")
        clock.now += environment.LOCATION_TTL_SECONDS  # 让上次取数过期，触发本次刷新
        await environment.refresh_if_stale(transport)
        assert state.snapshot().location is None  # 失败即丢弃，不保留陈旧值
        assert state.fresh() is True  # 失败也盖时间戳，避免每轮重试


async def test_refresh_skips_without_server_url_or_token(
    _state: tuple[environment.EnvironmentState, _Clock],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    state, _ = _state
    calls: list[str] = []
    transport = _transport(calls, payload={"location": None})

    monkeypatch.setattr(runtime_auth, "current", RuntimeAuthState(None, None))
    await environment.refresh_if_stale(transport)
    assert calls == []

    monkeypatch.setattr(
        runtime_auth, "current", RuntimeAuthState("login-token", "gw-token")
    )
    state.configure("")
    await environment.refresh_if_stale(transport)
    assert calls == []


def test_location_text_ignores_non_dict_and_blank_parts() -> None:
    assert environment._location_text(None) is None
    assert environment._location_text({"location": "杭州市"}) is None
    assert environment._location_text({"location": {"city": 1}}) is None
    text: Any = environment._location_text({"location": {"city": " 杭州市 "}})
    assert text.startswith("杭州市")


def test_traced_agent_wires_official_injection_config(
    _state: tuple[environment.EnvironmentState, Any],
) -> None:
    from agentscope.model import DashScopeChatModel

    from uwork_kernel.platform.assembly_timing import TracedAgent

    state, _ = _state

    class _StubModel:
        """官方 Agent 构造所需的最小模型面（不发起调用）。"""

        def __init__(self) -> None:
            self.model = "stub-model"
            self.context_size = 1_000_000
            self.parameters = DashScopeChatModel.Parameters()

    agent = TracedAgent(name="env-agent", system_prompt="", model=_StubModel())
    assert agent.injection_config.inject_runtime_state is False

    state.set_timezone("Asia/Shanghai")
    state.remember(
        "中国·浙江省·杭州市（按网络 IP 粗略推断，可能与实际不符；需要精确位置时请向用户确认）"
    )
    wired = TracedAgent(name="env-agent", system_prompt="", model=_StubModel())

    assert wired.injection_config.timezone == "Asia/Shanghai"
    assert set(wired.injection_config.extra_fields) == {"location"}
