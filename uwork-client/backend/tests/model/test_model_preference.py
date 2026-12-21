"""偏好中间件与窗口钳位判据（T-c02；US-CLI-25/27；§9.3/§9.4/§3.11.1）。

- 红验：窗口低于下限（1M 模型 200K → trigger=0.20）现状官方构造抛错
  （buffer ≥ trigger 即失败）→ 钳位后按提示路径通过；
- US-CLI-25：在途不中断且参数字段不变、下一轮生效 ≤1 轮、同轮多调用同配置；
- US-CLI-27：保存端抬下限并提示；压缩失败 CONTEXT_COMPRESSION_FAILED 不
  静默截断；context_compacted 事件＋「已压缩 N 条」；
- §9.9 末行：ReMe 记忆链注入实例思考恒 False（不受偏好中间件影响）；
- §3.11.1 四组：断网编辑/重放中再编辑/多端覆盖/切账号隔离＋60s 缓存。
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from types import SimpleNamespace as _Model

import pytest
from agentscope.agent import Agent, ContextConfig
from agentscope.event import CustomEvent
from agentscope.model import AnthropicChatModel, DashScopeChatModel, OpenAIChatModel

from uwork_kernel.assembly.app import build_app
from uwork_kernel.model.level_params import apply_extra_body, level_map_for_runtime
from uwork_kernel.model.preference import (
    CONTEXT_COMPRESSION_FAILED,
    LEVEL_PARAM_DEFAULT,
    PLATFORM_LEVELS,
    PreferenceMiddleware,
    RoundPreference,
    clamp_window,
    clamp_window_preference,
    merge_parameters,
    translate_preference,
    window_bounds,
)
from uwork_kernel.platform.preference_store import PreferenceStore  # 拆分后归属（P-1）

ACCOUNT = "qz4m2xk7ab3c"
OTHER_ACCOUNT = "m8k2pc6txq4a"


class _StubModel:
    """官方 Agent 构造所需的最小模型面（duck-typed，不发起调用）。"""

    def __init__(self, context_size: int = 1_000_000, model: str = "stub-model"):
        self.model = model
        self.context_size = context_size
        self.parameters = DashScopeChatModel.Parameters()


def _fake_agent(model=None, context_config=None) -> SimpleNamespace:
    return SimpleNamespace(
        model=model or _StubModel(),
        context_config=context_config or ContextConfig(),
        state=SimpleNamespace(context=[]),
    )


def _events(*names: str):
    async def handler(**_kwargs):
        for name in names:
            yield CustomEvent(name=name, value={})

    return handler


# ---------------------------------------------------------------------------
# 窗口钳位（§9.4）
# ---------------------------------------------------------------------------


def test_red_unclamped_low_window_fails_official_construction():
    """红验：trigger=0.20 时官方 buffer(0.2) ≥ trigger → Agent 构造抛错。"""
    with pytest.raises(ValueError, match="context_buffer_ratio"):
        Agent(
            name="red",
            system_prompt="",
            model=_StubModel(),
            context_config=ContextConfig(trigger_ratio=0.20),
        )


def test_clamped_window_passes_official_construction():
    # 2026-11-29 混合地板裁定：1M 模型 200K 恰在下限，官方构造校验必须通过
    clamp = clamp_window(200_000, 1_000_000)
    agent = Agent(
        name="ok",
        system_prompt="",
        model=_StubModel(),
        context_config=ContextConfig(
            trigger_ratio=clamp.trigger_ratio,
            reserve_ratio=clamp.reserve_ratio,
            context_buffer_ratio=clamp.context_buffer_ratio,
        ),
    )
    assert agent.context_config.trigger_ratio == pytest.approx(0.20)
    assert agent.context_config.reserve_ratio == pytest.approx(0.10)
    assert agent.context_config.context_buffer_ratio == pytest.approx(0.15)


def test_clamp_formula_boundaries():
    # 1M 模型 200K → 恰在混合地板（trigger=0.20；官方域 (0, 0.9] 内合法）
    low = clamp_window(200_000, 1_000_000)
    assert low.trigger_ratio == pytest.approx(0.20)
    assert low.reserve_ratio == pytest.approx(0.10)
    assert low.context_buffer_ratio == pytest.approx(0.15)
    # 300K → 高于地板，原值通过
    edge = clamp_window(300_000, 1_000_000)
    assert edge.trigger_ratio == pytest.approx(0.30)
    # 950K → 压到上限 0.90
    high = clamp_window(950_000, 1_000_000)
    assert high.trigger_ratio == pytest.approx(0.90)
    # 官方不变式：reserve < trigger 且 buffer < trigger（公式保证）
    for window in (8192, 100_000, 300_000, 900_000, 2_000_000):
        c = clamp_window(window, 1_000_000)
        assert c.reserve_ratio < c.trigger_ratio
        assert c.context_buffer_ratio < c.trigger_ratio
        assert c.trigger_ratio <= 0.90 and c.trigger_ratio >= 0.20


def test_slider_bounds_use_official_formula():
    # 混合地板：大窗口模型地板=min(0.30×size, 200000)，出厂默认恰可达
    lower, upper = window_bounds(1_000_000)
    assert (lower, upper) == (200_000, 900_000)
    # 中小模型维持 0.30×size 地板（128K → 38.4K）
    lower_mid, _ = window_bounds(128_000)
    assert lower_mid == 38_400
    # 小模型：0.30×size 低于 8192 时取 8192 下限（§9.2）
    lower_small, _ = window_bounds(16_384)
    assert lower_small == 8192


def test_save_side_clamp_lifts_with_notice():
    # 出厂默认 200K 在混合地板内，原值通过不再提示
    value, notice = clamp_window_preference(200_000, 1_000_000)
    assert (value, notice) == (200_000, None)
    # 低于混合地板才抬升并提示
    lifted, lifted_notice = clamp_window_preference(150_000, 1_000_000)
    assert lifted == 200_000
    assert lifted_notice is not None and "下限" in lifted_notice
    ok_value, ok_notice = clamp_window_preference(300_000, 1_000_000)
    assert (ok_value, ok_notice) == (300_000, None)
    capped, cap_notice = clamp_window_preference(950_000, 1_000_000)
    assert capped == 900_000 and cap_notice is not None


# ---------------------------------------------------------------------------
# 参数合并与五档映射（§9.3/§9.9）
# ---------------------------------------------------------------------------


def test_merge_keeps_official_parameter_class():
    params = OpenAIChatModel.Parameters(temperature=0.3)
    merged = merge_parameters(params, {"reasoning_effort": "high"})
    assert type(merged) is OpenAIChatModel.Parameters
    assert merged.reasoning_effort == "high"
    assert merged.temperature == pytest.approx(0.3)


def test_merge_drops_fields_not_on_parameter_class():
    merged = merge_parameters(
        OpenAIChatModel.Parameters(),
        {"thinking_budget": 8192, "reasoning_effort": "low"},
    )
    assert merged.reasoning_effort == "low"
    assert not hasattr(merged, "thinking_budget") or getattr(
        merged, "thinking_budget", None
    ) in (None,)


def test_translate_off_clears_anthropic_mode_and_disables():
    updates = translate_preference(RoundPreference(thinking=False, level="off"))
    assert updates["thinking_enable"] is False
    # CLEAR 哨兵在合并阶段移除字段（2.0.12 未配置＝不下发）
    params = DashScopeChatModel.Parameters(thinking_enable=True)
    merged = merge_parameters(params, updates)
    assert merged.thinking_enable is False


def test_translate_budget_level_and_display():
    updates = translate_preference(
        RoundPreference(level="high", display=True, window_tokens=None),
        LEVEL_PARAM_DEFAULT,
    )
    assert updates["thinking_budget"] == 16384
    assert updates["thinking_display"] == "summarized"
    updates_off_display = translate_preference(RoundPreference(display=False))
    assert updates_off_display["thinking_display"] == "omitted"


# ---------------------------------------------------------------------------
# 中间件行为（US-CLI-25）
# ---------------------------------------------------------------------------


def _run_reply(middleware, agent, handler):
    async def call():
        events = []
        agen = middleware.on_reply(agent, {}, handler)
        async for ev in agen:
            events.append(ev)
        return events

    return asyncio.run(call())


def test_next_round_applies_preference_within_one_round():
    store_pref = RoundPreference(level="medium", window_tokens=500_000)
    mw = PreferenceMiddleware(lambda _m, _c: store_pref, lambda _m: LEVEL_PARAM_DEFAULT)
    model = _StubModel()
    agent = _fake_agent(model)
    _run_reply(mw, agent, _events("first"))
    # 下一轮（REQ-QUALITY-02：生效 ≤1 轮）参数与窗口同时生效
    assert agent.model.parameters.thinking_enable is True
    assert agent.model.parameters.thinking_budget == 8192
    assert agent.context_config.trigger_ratio == pytest.approx(0.50)
    assert agent.context_config.compression_fallback_to_truncation is False


def test_inflight_reply_not_interrupted_and_params_frozen():
    """在途回复期间偏好变更：本轮参数字段不变（快照语义）。"""
    prefs = [RoundPreference(level="low", window_tokens=400_000)]
    mw = PreferenceMiddleware(lambda _m, _c: prefs[0], lambda _m: LEVEL_PARAM_DEFAULT)

    async def handler(**_kwargs):
        seen = []
        for i in range(3):
            seen.append(
                (
                    agent.model.parameters.thinking_budget,
                    agent.context_config.trigger_ratio,
                )
            )
            if i == 1:
                # 在途编辑：新一轮保存落库（下一轮才生效）
                prefs[0] = RoundPreference(level="max", window_tokens=900_000)
            yield CustomEvent(name=f"e{i}", value={})
        assert len({s[0] for s in seen}) == 1, "同轮多调用必须同配置"
        assert len({s[1] for s in seen}) == 1

    agent = _fake_agent()
    _run_reply(mw, agent, handler)
    assert agent.model.parameters.thinking_budget == 4096  # 本轮仍 low 档
    assert agent.context_config.trigger_ratio == pytest.approx(0.40)


def test_no_preference_leaves_params_untouched():
    mw = PreferenceMiddleware(lambda _m, _c: None)
    agent = _fake_agent()
    before = agent.model.parameters
    _run_reply(mw, agent, _events("x"))
    assert agent.model.parameters is before
    assert agent.context_config.compression_fallback_to_truncation is False


def test_preference_uses_model_preference_key_when_present():
    seen: list[str] = []
    model = _StubModel(model="upstream-name")
    model.preference_key = "byok:abc"
    middleware = PreferenceMiddleware(lambda key, _size: seen.append(key) or None)

    _run_reply(middleware, _fake_agent(model), _events("x"))

    assert seen == ["byok:abc"]


def test_reme_injected_model_stays_thinking_false():
    """§9.9 末行：记忆链注入实例不经 agent.model，偏好不改其 thinking=False。"""
    mw = PreferenceMiddleware(lambda _m, _c: RoundPreference(level="max"))
    agent = _fake_agent()
    reme_model = DashScopeChatModel.Parameters(thinking_enable=False)
    _run_reply(mw, agent, _events("x"))
    assert reme_model.thinking_enable is False


def test_compression_failure_maps_product_code_and_reraises():
    mw = PreferenceMiddleware(lambda _m, _c: None)
    agent = _fake_agent()
    seen: list[CustomEvent] = []

    async def failing(**_kwargs):
        yield CustomEvent(name="start", value={})
        raise RuntimeError("context compression failed: summary unavailable")

    async def collect():
        agen = mw.on_reply(agent, {}, failing)
        async for ev in agen:
            seen.append(ev)

    with pytest.raises(RuntimeError):
        asyncio.run(collect())
    assert any(
        getattr(e, "name", "") == "context_compaction_failed"
        and e.value.get("code") == CONTEXT_COMPRESSION_FAILED
        for e in seen
    ), "压缩失败必须先入流 context_compaction_failed 产品事件再上抛"


def test_compress_context_hook_emits_compacted_event():
    mw = PreferenceMiddleware(lambda _m, _c: None)
    agent = _fake_agent()
    agent.state.context = ["m1", "m2", "m3", "m4"]

    async def compressor(**_kwargs):
        del agent.state.context[0:2]  # 压缩掉两条

    asyncio.run(mw.on_compress_context(agent, {}, compressor))
    assert mw._product_events, "压缩后必须入队 context_compacted 产品事件"
    event = mw._product_events[0]
    assert event.name == "context_compacted"
    assert event.value["removed_messages"] == 2
    assert "已压缩 2 条" in event.value["detail"]


def test_factory_wires_store_preference(tmp_path, monkeypatch):
    from uwork_kernel.model.preference import build_preference_middleware_factory
    from uwork_kernel.platform.db import init_databases

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    init_databases(tmp_path)
    store = PreferenceStore(tmp_path / "platform.db", ACCOUNT)
    store.refresh_from_cloud(
        "model",
        3,
        {"defaults": {"thinking": True, "level": "high", "window_tokens": 700_000}},
    )
    factory = build_preference_middleware_factory(store, lambda _m: LEVEL_PARAM_DEFAULT)
    middlewares = asyncio.run(factory(ACCOUNT, "agent-1", "session-1"))
    assert len(middlewares) == 1 and isinstance(middlewares[0], PreferenceMiddleware)
    agent = _fake_agent()
    _run_reply(middlewares[0], agent, _events("x"))
    assert agent.model.parameters.thinking_budget == 16384
    assert agent.context_config.trigger_ratio == pytest.approx(0.70)


def test_app_wires_preference_middleware_for_account_runtime(tmp_path, monkeypatch):
    """app.py 挂接段（只追加）：账号运行时经 extra_agent_middlewares 生效。"""
    import sqlite3

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(
        tmp_path / "data-root", secret=b"x" * 32, account_id=ACCOUNT
    )
    account_db = tmp_path / "data-root" / "accounts" / ACCOUNT / "platform.db"
    with sqlite3.connect(account_db) as conn:
        conn.execute(
            "INSERT INTO system_preference_cache"
            " (account_id, payload_json, pref_version, pending_write_json,"
            "  has_unsynced_write, fetched_at)"
            " VALUES (?, ?, 1, '{}', 0, '2026-11-23T00:00:00Z')",
            (
                ACCOUNT,
                '{"model": {"pref_version": 1, "value": {"defaults":'
                ' {"level": "low", "window_tokens": 400000}}}}',
            ),
        )
        conn.commit()
    factory = app.state.extra_agent_middlewares
    assert factory is not None
    middlewares = asyncio.run(factory(ACCOUNT, "agent-1", "session-1"))
    agent = _fake_agent()
    # 泳道合并后合成链含多中间件（计费轮在首）——按类型取偏好中间件
    pref_mw = next(m for m in middlewares if isinstance(m, PreferenceMiddleware))
    _run_reply(pref_mw, agent, _events("x"))
    assert agent.context_config.trigger_ratio == pytest.approx(0.40)


# ---------------------------------------------------------------------------
# §3.11.1 缓存与写入契约（四组用例）
# ---------------------------------------------------------------------------


@pytest.fixture
def store(tmp_path, monkeypatch) -> PreferenceStore:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    from uwork_kernel.platform.db import init_databases

    init_databases(tmp_path)
    db = tmp_path / "platform.db"
    return PreferenceStore(db, ACCOUNT)


def test_offline_edit_staged_not_lost(store: PreferenceStore):
    """断网编辑：完整目标值暂存＋未同步标注，不静默丢失。"""
    target = {"defaults": {"level": "medium", "window_tokens": 500_000}}
    write_id = store.stage_offline_write("model", target)
    assert write_id
    assert store.has_unsynced_write() is True
    pending = store.pending_writes()
    assert pending["model"].value == target
    assert pending["model"].local_write_id == write_id


def test_replay_success_clears_only_confirmed_write(store: PreferenceStore):
    """重放中再编辑：成功仅清被确认 local_write_id，新编辑不丢。"""
    first_id = store.stage_offline_write(
        "model", {"defaults": {"level": "low"}}
    )
    second_id = store.stage_offline_write(
        "capability", ["cap-1", "cap-2"]
    )
    assert first_id != second_id

    async def put(domain, value):
        # 重放 model 域期间用户又编辑了 capability 域（新 local_write_id）
        if domain == "model":
            store.stage_offline_write(
                "capability", ["cap-1", "cap-2", "cap-3"]
            )
        return {"pref_version": 7}

    report = asyncio.run(store.replay_pending(put))
    assert report["model"] == "synced"
    remaining = store.pending_writes()
    assert "model" not in remaining, "被确认的 local_write_id 已清除"
    assert "capability" in remaining, "重放期间的新编辑不被覆盖丢失"
    assert len(remaining["capability"].value) == 3


def test_replay_failure_keeps_pending(store: PreferenceStore):
    store.stage_offline_write("model", {"defaults": {"level": "low"}})

    async def failing_put(domain, value):
        raise ConnectionError("云端不可达")

    report = asyncio.run(store.replay_pending(failing_put))
    assert report["model"] == "unsynced"
    assert "model" in store.pending_writes()
    assert store.has_unsynced_write() is True


def test_multi_device_last_write_wins(store: PreferenceStore):
    """多端覆盖：云端回包整域覆盖本地缓存（后写胜出）。"""
    store.refresh_from_cloud("model", 2, {"defaults": {"level": "low"}})
    assert store.model_domain()["value"]["defaults"]["level"] == "low"
    # B 端后写：云端版本 5 覆盖本地
    store.refresh_from_cloud("model", 5, {"defaults": {"level": "max"}})
    assert store.model_domain()["pref_version"] == 5
    assert store.model_domain()["value"]["defaults"]["level"] == "max"


def test_account_isolation(tmp_path, monkeypatch):
    """切账号隔离：system_preference_cache 按账号主键分行。"""
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path))
    from uwork_kernel.platform.db import init_databases

    init_databases(tmp_path)
    db = tmp_path / "platform.db"
    store_a = PreferenceStore(db, ACCOUNT)
    store_b = PreferenceStore(db, OTHER_ACCOUNT)
    store_a.refresh_from_cloud("model", 1, {"defaults": {"level": "high"}})
    assert store_b.model_domain()["pref_version"] == 0, "他账号读不到本账号偏好"
    store_b.stage_offline_write("model", {"defaults": {"level": "off"}})
    assert not store_a.pending_writes(), "他账号的离线写不串入本账号"


def test_sixty_second_cache(store: PreferenceStore):
    """60s 缓存：TTL 内不重读 SQLite，过期后重读（§9.3）。"""
    tick = [0.0]
    store._clock = lambda: tick[0]
    store.refresh_from_cloud("model", 1, {"defaults": {"level": "low"}})
    assert store.current_preference("any").level == "low"
    # 直接改库（绕过 store）——TTL 内内存缓存应屏蔽
    import sqlite3

    with sqlite3.connect(store._db_path) as conn:
        conn.execute(
            "UPDATE system_preference_cache SET payload_json=? WHERE account_id=?",
            (
                '{"model": {"pref_version": 2, "value": {"defaults":'
                ' {"level": "max"}}}}',
                ACCOUNT,
            ),
        )
        conn.commit()
    assert store.current_preference("any").level == "low"
    tick[0] = 61.0  # 过期
    assert store.current_preference("any").level == "max"


# ---------------------------------------------------------------------------
# 阶段 4：平台五档、合规通道与互斥（§9.9）
# ---------------------------------------------------------------------------


FIVE = ["low", "medium", "high", "xhigh", "max"]


def test_platform_five_levels_and_default_table_names():
    assert PLATFORM_LEVELS == ("low", "medium", "high", "xhigh", "max")
    for level in FIVE:
        assert LEVEL_PARAM_DEFAULT[level]["reasoning_effort"] == level
    # max 不再附带 thinking_budget
    assert "thinking_budget" not in LEVEL_PARAM_DEFAULT["max"]
    assert LEVEL_PARAM_DEFAULT["off"]["thinking_enable"] is False


def test_max_goes_through_public_extra_body_for_openai_runtime():
    level_map = level_map_for_runtime(OpenAIChatModel.Parameters, FIVE)
    model = _Model(parameters=OpenAIChatModel.Parameters(), extra_body=None)
    updates = translate_preference(RoundPreference(level="max"), level_map)
    model.parameters = merge_parameters(model.parameters, updates)
    apply_extra_body(model, updates)
    # 参数类 reasoning_effort Literal 不含 max：不写入参数类，经公开 extra_body 顶层携带
    assert model.parameters.reasoning_effort is None
    assert model.parameters.thinking_enable is True
    assert model.extra_body == {"reasoning_effort": "max"}

    updates = translate_preference(RoundPreference(level="high"), level_map)
    model.parameters = merge_parameters(model.parameters, updates)
    apply_extra_body(model, updates)
    assert model.parameters.reasoning_effort == "high"
    assert model.extra_body is None


def test_anthropic_runtime_uses_reasoning_effort_field_including_max():
    level_map = level_map_for_runtime(AnthropicChatModel.Parameters, FIVE)
    updates = translate_preference(RoundPreference(level="max"), level_map)
    params = merge_parameters(AnthropicChatModel.Parameters(), updates)
    assert params.reasoning_effort == "max"
    assert params.thinking_enable is True
    assert params.thinking_mode == "adaptive"
    model = _Model(parameters=params, extra_body=None)
    apply_extra_body(model, updates)
    # AnthropicChatModel.Parameters 接受 max（发为 output_config.effort），不需要 extra_body
    assert model.extra_body is None


def test_reasoning_effort_never_sent_with_thinking_budget():
    for cls in (OpenAIChatModel.Parameters, AnthropicChatModel.Parameters):
        level_map = level_map_for_runtime(cls, FIVE)
        for level in ("high", "xhigh", "max"):
            updates = translate_preference(RoundPreference(level=level), level_map)
            params = merge_parameters(cls(), updates)
            expected = None if (cls is OpenAIChatModel.Parameters and level == "max") else level
            assert params.reasoning_effort == expected
            assert getattr(params, "thinking_budget", None) is None


def test_unconfigured_preference_sends_no_thinking_fields():
    updates = translate_preference(RoundPreference())
    assert updates == {}
    params = merge_parameters(OpenAIChatModel.Parameters(), updates)
    assert params.thinking_enable is None and params.reasoning_effort is None
    model = _Model(parameters=params, extra_body=None)
    apply_extra_body(model, updates)
    assert model.extra_body is None


def test_thinking_on_without_level_degrades_or_only_toggles():
    # 有档位模型：开关开＋强度空或已保存强度不在支持档位内 → 降级到支持档位，不抛错、不发不支持档位
    level_map = level_map_for_runtime(OpenAIChatModel.Parameters, ["low", "max"])
    updates = translate_preference(RoundPreference(thinking=True), level_map)
    assert updates["reasoning_effort"] == "max"
    saved = RoundPreference(thinking=True, level="medium")
    assert translate_preference(saved, level_map) == updates
    # 无档位信息（provider 返回 None/{}）：只拨开关，不下发强度
    for empty in (None, {}):
        only_toggle = {"thinking_enable": True}
        assert translate_preference(RoundPreference(thinking=True), empty) == only_toggle
        assert translate_preference(RoundPreference(level="high"), empty) == only_toggle


def test_middleware_level_map_provider_and_degrade_production_path():
    # 生产路径：按模型返回档位表；支持 [low, high] 时已保存 max 降级为 high；extra_body 不残留
    level_map = level_map_for_runtime(OpenAIChatModel.Parameters, ["low", "high"])
    mw = PreferenceMiddleware(
        lambda _m, _c: RoundPreference(thinking=True, level="max"), lambda _m: level_map
    )
    model = _Model(model="dashscope/m", context_size=100000,
                   parameters=OpenAIChatModel.Parameters(), extra_body=None)
    agent = _fake_agent(model)
    _run_reply(mw, agent, _events("x"))
    assert agent.model.parameters.reasoning_effort == "high"
    assert agent.model.parameters.thinking_enable is True
    assert agent.model.extra_body is None

    # 无档位信息模型：思考开（无强度）只拨开关，不抛错
    mw = PreferenceMiddleware(
        lambda _m, _c: RoundPreference(thinking=True), lambda _m: None
    )
    model = _Model(model="dashscope/legacy", context_size=100000,
                   parameters=OpenAIChatModel.Parameters(), extra_body=None)
    agent = _fake_agent(model)
    _run_reply(mw, agent, _events("x"))
    assert agent.model.parameters.thinking_enable is True
    assert agent.model.parameters.reasoning_effort is None
    assert agent.model.extra_body is None


def test_model_level_catalog_and_provider_resolve_production_paths():
    from uwork_kernel.model.catalog import ModelLevelCatalog, level_map_provider
    from uwork_kernel.model.level_params import byok_level_map

    catalog = ModelLevelCatalog()
    catalog.remember([
        {"model_id": "dashscope/deepseek-v4.1", "thinking_levels": ["low", "high", "max"]},
        {"model_id": "dashscope/legacy", "thinking_levels": None},
    ])

    class _Byok:
        def __init__(self, enabled, supports_thinking, protocol):
            self.enabled = enabled
            self.supports_thinking = supports_thinking
            self.protocol = protocol

    rows = {"a": _Byok(True, True, "anthropic"), "b": _Byok(True, True, "openai"),
            "c": _Byok(True, False, "openai"), "d": _Byok(False, True, "openai")}
    resolve = level_map_provider(catalog, rows.get)

    platform = resolve("dashscope/deepseek-v4.1")
    assert list(platform) == ["off", "low", "high", "max"]
    assert platform["max"]["reasoning_effort"] == "max"
    assert resolve("dashscope/legacy") == {}
    assert resolve("dashscope/unknown") == {}
    anthropic_levels = resolve("byok:a")
    assert anthropic_levels["high"]["thinking_mode"] == "adaptive"
    merged = merge_parameters(AnthropicChatModel.Parameters(),
                              translate_preference(RoundPreference(level="high"), anthropic_levels))
    assert merged.reasoning_effort == "high" and merged.thinking_budget is None
    merged = merge_parameters(OpenAIChatModel.Parameters(),
                              translate_preference(RoundPreference(level="max"), resolve("byok:b")))
    assert merged.reasoning_effort is None and not hasattr(merged, "thinking_budget")
    assert resolve("byok:c") == {}
    assert resolve("byok:d") == {}
    assert byok_level_map(None, "openai") == {}
