"""内置模板目录（§10.11）：18 条、字段齐全、零技术词。"""

from __future__ import annotations

from uwork_kernel.automation.templates import TEMPLATES, template_views

BANNED_WORDS = (
    "模型",
    "来源",
    "维度",
    "索引",
    "集合",
    "块数",
    "解析",
    "分块",
    "嵌入",
    "向量",
    "提示词",
    "表达式",
    "调度器",
    "触发器",
    "cron",
    "occurrence",
)
FIELDS = {
    "id",
    "title",
    "description",
    "icon",
    "default_schedule",
    "default_schedule_text",
    "default_prompt",
}


def test_catalog_has_eighteen_unique_templates() -> None:
    views = template_views()
    assert len(views) == 18
    assert len({view["id"] for view in views}) == 18
    assert len(TEMPLATES) == 18


def test_views_carry_registered_fields() -> None:
    for view in template_views():
        assert set(view) == FIELDS
        assert view["title"].strip()
        assert view["description"].strip()
        assert view["icon"].strip()
        assert view["default_prompt"].strip()


def test_single_shot_template_leaves_time_to_user() -> None:
    views = {view["id"]: view for view in template_views()}
    checkup = views["health-checkup"]
    assert checkup["default_schedule"] is None
    assert checkup["default_schedule_text"] == ""
    others = [view for view in template_views() if view["id"] != "health-checkup"]
    assert all(view["default_schedule"] for view in others)
    assert all(view["default_schedule_text"] for view in others)


def test_calendar_templates_do_not_pin_timezone() -> None:
    for view in template_views():
        schedule = view["default_schedule"]
        if schedule is not None and schedule["type"] == "calendar":
            assert "timezone" not in schedule


def test_catalog_is_free_of_technical_words() -> None:
    for view in template_views():
        text = " ".join(
            str(value) for value in view.values() if isinstance(value, str)
        )
        for word in BANNED_WORDS:
            assert word not in text, (view["id"], word)
