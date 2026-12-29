"""内置任务模板目录（§10.11 单一真源；只读、随产品分发、不联网）。

模板不写死时区：日历型由内核按用户本机时区补齐（§10.2），人读文案与时区无关。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from uwork_kernel.automation.schedule_text import schedule_text


@dataclass(frozen=True)
class Template:
    id: str
    title: str
    description: str
    icon: str
    default_schedule: dict[str, Any] | None
    default_prompt: str


def _calendar(cron: str) -> dict[str, Any]:
    return {"type": "calendar", "cron": cron}


TEMPLATES: tuple[Template, ...] = (
    Template(
        id="daily-ai-news",
        title="每日 AI 新闻推送",
        description="每天早上汇总人工智能行业要闻",
        icon="news",
        default_schedule=_calendar("0 9 * * *"),
        default_prompt=(
            "请汇总过去 24 小时内人工智能行业的重要新闻，整理成 5 条要点，"
            "每条用一句话说明并附原文链接，最后给一句总体判断。"
        ),
    ),
    Template(
        id="daily-english-words",
        title="每日 5 个英语单词",
        description="每天记 5 个实用英语单词",
        icon="book",
        default_schedule=_calendar("0 8 * * *"),
        default_prompt=(
            "请挑 5 个日常和工作中常用的英语单词，每个词给出音标、中文释义和一个例句，"
            "最后用其中两个词造一个短句。"
        ),
    ),
    Template(
        id="bedtime-story",
        title="每日儿童睡前故事",
        description="每晚讲一个适合孩子的睡前故事",
        icon="moon",
        default_schedule=_calendar("0 20 * * *"),
        default_prompt=(
            "请讲一个 5 分钟左右、适合 6 岁孩子的睡前故事，情节温暖、结尾安静，"
            "用中文口语叙述，结尾不要提问题。"
        ),
    ),
    Template(
        id="weekly-work-report",
        title="每周工作周报",
        description="每周五整理本周工作周报",
        icon="doc",
        default_schedule=_calendar("0 17 * * 5"),
        default_prompt=(
            "请根据我本周在工作空间里的文档和记录整理一份工作周报，"
            "包含本周完成事项、遇到的问题和下周计划三部分，每部分不超过 5 条。"
        ),
    ),
    Template(
        id="classic-movie",
        title="经典电影推荐",
        description="每周推荐一部值得看的经典电影",
        icon="film",
        default_schedule=_calendar("0 20 * * 6"),
        default_prompt=(
            "请推荐一部经典电影，说明它为什么值得看、适合什么心情下观看，"
            "并给出一句话剧情简介，不要剧透结局。"
        ),
    ),
    Template(
        id="history-today",
        title="历史上的今天",
        description="每天讲几件历史上今天发生的大事",
        icon="history",
        default_schedule=_calendar("0 8 * * *"),
        default_prompt=(
            "请介绍历史上今天发生的 3 件重要事件，每件用两三句话说明背景和影响，并注明年份。"
        ),
    ),
    Template(
        id="daily-why",
        title="每日一个为什么",
        description="每天解答一个生活中的为什么",
        icon="question",
        default_schedule=_calendar("0 12 * * *"),
        default_prompt=(
            "请挑一个日常生活里常被问到的「为什么」，用通俗中文解释原因，"
            "先给结论再讲原理，全文不超过 300 字。"
        ),
    ),
    Template(
        id="parents-reminder",
        title="父母联系提醒",
        description="每周提醒给父母打个电话",
        icon="phone",
        default_schedule=_calendar("0 19 * * 0"),
        default_prompt="请提醒我给父母打个电话，并给出三个可以聊的话题。",
    ),
    Template(
        id="health-checkup",
        title="体检预约提醒",
        description="提醒我预约年度体检",
        icon="hospital",
        default_schedule=None,
        default_prompt=(
            "请提醒我预约年度体检，列出需要提前准备的事项（空腹、既往报告、证件等），"
            "并给出本周内可预约的时间建议。"
        ),
    ),
    Template(
        id="interview-prep",
        title="面试准备提醒",
        description="每周提醒推进面试准备",
        icon="briefcase",
        default_schedule=_calendar("0 9 * * 1"),
        default_prompt=(
            "请提醒我推进本周的面试准备，给出三项具体任务（常见问题演练、项目复盘、提问准备），"
            "并各附一句执行要点。"
        ),
    ),
    Template(
        id="meeting-prep",
        title="会议前准备",
        description="工作日早上梳理当天会议准备",
        icon="calendar",
        default_schedule=_calendar("0 8 * * 1-5"),
        default_prompt=(
            "请梳理我今天的会议安排，对每场会议给出需要提前准备的材料清单和一句开场目标；"
            "没有会议时说明今天没有需要准备的会议。"
        ),
    ),
    Template(
        id="pet-wallpaper",
        title="可爱萌宠手机壁纸",
        description="每天换一张可爱萌宠壁纸",
        icon="image",
        default_schedule=_calendar("0 7 * * *"),
        default_prompt=(
            "请找一张可爱的萌宠图片保存到工作空间，并告诉我文件位置；"
            "图片要适合做手机壁纸，竖版优先。"
        ),
    ),
    Template(
        id="weather-commute",
        title="每日天气与出行提醒",
        description="每天早上提醒天气和出行建议",
        icon="cloud",
        default_schedule=_calendar("30 7 * * *"),
        default_prompt=(
            "请查询我所在城市今天的天气，给出气温、降雨概率和穿衣、出行建议，"
            "控制在 100 字以内；如果还不清楚我所在的城市，请先问我一次。"
        ),
    ),
    Template(
        id="competitor-tracking",
        title="每周竞品动态追踪",
        description="每周一汇总竞品最新动态",
        icon="radar",
        default_schedule=_calendar("0 9 * * 1"),
        default_prompt=(
            "请汇总我关注的竞品本周的公开动态（产品更新、定价、招聘、对外发布），"
            "按重要性给出 5 条，每条附链接和一句影响判断。"
        ),
    ),
    Template(
        id="download-cleanup",
        title="每日下载文件夹清理",
        description="每天整理下载文件夹",
        icon="folder",
        default_schedule=_calendar("0 18 * * *"),
        default_prompt=(
            "请检查我的下载文件夹，把超过 30 天未修改的文件按类型归类列出，生成一份可清理清单，"
            "等我确认后再移动到归档目录，不要直接删除。"
        ),
    ),
    Template(
        id="midday-boost",
        title="午间充电站",
        description="工作日中午给一段放松内容",
        icon="sun",
        default_schedule=_calendar("30 12 * * 1-5"),
        default_prompt=(
            "请给我一段 5 分钟的午间放松内容：一则轻松的小知识、一个小笑话和三个简单的伸展动作，"
            "用中文口语表达。"
        ),
    ),
    Template(
        id="daily-data-report",
        title="每日数据报表更新",
        description="工作日早上更新数据报表",
        icon="table",
        default_schedule=_calendar("0 8 * * 1-5"),
        default_prompt=(
            "请根据工作空间里最新的数据文件更新日报表格，并写出三行结论："
            "昨日关键指标、异常波动和今天需要关注的一项。"
        ),
    ),
    Template(
        id="monthly-billing",
        title="每月账单与订阅盘点",
        description="每月初盘点账单和订阅",
        icon="receipt",
        default_schedule=_calendar("0 10 1 * *"),
        default_prompt=(
            "请盘点我上个月的账单和订阅，列出每项支出金额与续费日期，"
            "标出可以取消或降档的项目，最后给出本月建议保留的订阅清单。"
        ),
    ),
)


def template_views() -> list[dict[str, Any]]:
    """端点视图（§10.10）：default_schedule 为空表示单次模板需用户选择时间。"""
    return [
        {
            "id": item.id,
            "title": item.title,
            "description": item.description,
            "icon": item.icon,
            "default_schedule": item.default_schedule,
            "default_schedule_text": (
                ""
                if item.default_schedule is None
                else schedule_text(item.default_schedule)
            ),
            "default_prompt": item.default_prompt,
        }
        for item in TEMPLATES
    ]
