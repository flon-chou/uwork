"""``/v1/automation`` 端点面（§10.10）：视图字段、状态码与错误体。"""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI

from uwork_kernel.automation import store
from uwork_kernel.automation.api import build_automation_router
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.platform.db import tx_db

PROMPT = "每天把下载文件夹里超过 30 天的文件列出来"
CALENDAR = {"type": "calendar", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}
DEFINITION_FIELDS = {
    "id",
    "name",
    "prompt",
    "schedule",
    "schedule_text",
    "space_id",
    "enabled",
    "revision",
    "next_due_at",
    "model_id",
    "expires_at",
    "output_mode",
    "unattended",
    "created_at",
    "updated_at",
}
OCCURRENCE_FIELDS = {
    "id",
    "task_id",
    "task_name",
    "task_deleted",
    "trigger_type",
    "planned_at",
    "started_at",
    "finished_at",
    "status",
    "session_id",
    "rerun_of",
    "missed_count",
    "covered_from",
    "covered_through",
    "report",
}
TEMPLATE_FIELDS = {
    "id",
    "title",
    "description",
    "icon",
    "default_schedule",
    "default_schedule_text",
    "default_prompt",
}


def _request(
    service: AutomationService, method: str, url: str, **kwargs: Any
) -> httpx.Response:
    async def run() -> httpx.Response:
        app = FastAPI()
        app.include_router(build_automation_router(service))
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://kernel"
        ) as client:
            return await client.request(method, url, **kwargs)

    return asyncio.run(run())


def _create(
    service: AutomationService, space: str, **overrides: Any
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "name": "整理下载文件夹",
        "prompt": PROMPT,
        "schedule": CALENDAR,
        "space_id": space,
    }
    payload.update(overrides)
    response = _request(service, "POST", "/v1/automation/tasks", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def test_create_returns_201_and_definition_view(
    service: AutomationService, space_id: str
) -> None:
    view = _create(service, space_id, source="template")

    assert set(view) == DEFINITION_FIELDS
    assert view["schedule"] == CALENDAR
    assert view["schedule_text"] == "每天 09:00"
    assert view["enabled"] is True
    assert view["revision"] == 1
    assert view["next_due_at"]


def test_list_hides_tombstones_and_include_deleted_returns_archive(
    service: AutomationService, space_id: str
) -> None:
    first = _create(service, space_id)
    second = _create(service, space_id, name="第二个任务")
    deleted = _request(
        service,
        "DELETE",
        f"/v1/automation/tasks/{second['id']}",
        json={"confirm": True},
    )
    assert deleted.status_code == 204

    listed = _request(service, "GET", "/v1/automation/tasks").json()["tasks"]
    assert [item["id"] for item in listed] == [first["id"]]
    archived = _request(
        service, "GET", "/v1/automation/tasks", params={"include_deleted": True}
    ).json()["tasks"]
    assert [item["id"] for item in archived] == [second["id"]]
    assert set(archived[0]) == DEFINITION_FIELDS


def test_patch_returns_updated_view(
    service: AutomationService, space_id: str
) -> None:
    view = _create(service, space_id)
    response = _request(
        service,
        "PATCH",
        f"/v1/automation/tasks/{view['id']}",
        json={"name": "新名称", "enabled": False},
    )

    assert response.status_code == 200
    updated = response.json()
    assert updated["name"] == "新名称"
    assert updated["enabled"] is False
    assert updated["revision"] == 2
    assert updated["next_due_at"] is None


def test_delete_requires_confirmation(
    service: AutomationService, space_id: str
) -> None:
    view = _create(service, space_id)
    rejected = _request(
        service, "DELETE", f"/v1/automation/tasks/{view['id']}", json={}
    )
    assert rejected.status_code == 422
    assert rejected.json()["detail"]["code"] == "AUTOMATION_TASK_INVALID"

    accepted = _request(
        service,
        "DELETE",
        f"/v1/automation/tasks/{view['id']}",
        json={"confirm": True},
    )
    assert accepted.status_code == 204
    assert accepted.content == b""


def test_occurrence_view_omits_internal_columns(
    service: AutomationService, space_id: str, account_dir: Path
) -> None:
    view = _create(service, space_id)
    with tx_db(account_dir / "platform.db") as conn:
        for index in range(2):
            planned = f"2026-12-0{index + 1}T01:00:00+00:00"
            store.insert_occurrence(
                conn,
                task_id=view["id"],
                definition_revision=1,
                trigger_key=f"scheduled:1:{index}",
                trigger_type="scheduled",
                planned_at=planned,
                status="pending",
                snapshot={"prompt": PROMPT},
                created_at=planned,
            )

    response = _request(
        service, "GET", "/v1/automation/occurrences", params={"task_id": view["id"]}
    )
    body = response.json()
    assert body["total"] == 2
    assert body["next_cursor"] is None
    assert set(body["occurrences"][0]) == OCCURRENCE_FIELDS
    assert [item["planned_at"] for item in body["occurrences"]] == [
        "2026-12-02T01:00:00+00:00",
        "2026-12-01T01:00:00+00:00",
    ]
    assert body["occurrences"][0]["task_name"] == view["name"]
    assert body["occurrences"][0]["task_deleted"] is False
    assert all(item["report"] is None for item in body["occurrences"])
    assert PROMPT not in response.text

    first = _request(
        service,
        "GET",
        "/v1/automation/occurrences",
        params={"task_id": view["id"], "limit": 1},
    ).json()
    assert [item["planned_at"] for item in first["occurrences"]] == [
        "2026-12-02T01:00:00+00:00"
    ]
    assert first["next_cursor"] is not None
    page = _request(
        service,
        "GET",
        "/v1/automation/occurrences",
        params={"task_id": view["id"], "limit": 1, "before": first["next_cursor"]},
    ).json()
    assert [item["planned_at"] for item in page["occurrences"]] == [
        "2026-12-01T01:00:00+00:00"
    ]
    assert page["next_cursor"] is None


def test_rerun_endpoint_is_idempotent_and_guards_conflicts(
    service: AutomationService,
    space_id: str,
    account_dir: Path,
    set_watermark: Any,
) -> None:
    view = _create(service, space_id)
    set_watermark(view["id"], datetime.now(UTC) - timedelta(days=2))
    _request(
        service, "PATCH", f"/v1/automation/tasks/{view['id']}", json={"name": "对账"}
    )
    occurrences = _request(
        service, "GET", "/v1/automation/occurrences", params={"task_id": view["id"]}
    ).json()["occurrences"]
    missed = [item for item in occurrences if item["status"] == "missed"][0]

    payload = {"occurrence_id": missed["id"], "idempotency_id": "intent-1"}
    first = _request(
        service, "POST", f"/v1/automation/tasks/{view['id']}/rerun", json=payload
    )
    assert first.status_code == 200
    again = _request(
        service, "POST", f"/v1/automation/tasks/{view['id']}/rerun", json=payload
    )
    assert again.json()["id"] == first.json()["id"]
    assert first.json()["trigger_type"] == "manual"
    assert first.json()["rerun_of"] == missed["id"]

    listed = _request(
        service, "GET", "/v1/automation/occurrences", params={"task_id": view["id"]}
    ).json()
    assert listed["total"] == 1
    assert [item["id"] for item in listed["occurrences"]] == [first.json()["id"]]
    rerun_missed = _request(
        service,
        "GET",
        "/v1/automation/occurrences",
        params={"task_id": view["id"], "status": "missed"},
    ).json()
    assert rerun_missed["total"] == 0

    conflict = _request(
        service,
        "POST",
        f"/v1/automation/tasks/{view['id']}/rerun",
        json={"occurrence_id": first.json()["id"], "idempotency_id": "intent-2"},
    )
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "AUTOMATION_RERUN_CONFLICT"


def test_templates_endpoint_returns_catalog(service: AutomationService) -> None:
    body = _request(service, "GET", "/v1/automation/templates").json()

    assert len(body["templates"]) == 18
    assert set(body["templates"][0]) == TEMPLATE_FIELDS


def test_error_bodies_carry_registered_codes(
    service: AutomationService, space_id: str
) -> None:
    missing = _request(
        service, "PATCH", "/v1/automation/tasks/missing", json={"name": "x"}
    )
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "AUTOMATION_TASK_NOT_FOUND"

    bad_cursor = _request(
        service, "GET", "/v1/automation/occurrences", params={"before": "not-a-cursor"}
    )
    assert bad_cursor.status_code == 422
    assert bad_cursor.json()["detail"]["code"] == "AUTOMATION_TASK_INVALID"

    bad_status = _request(
        service, "GET", "/v1/automation/occurrences", params={"status": "unknown"}
    )
    assert bad_status.status_code == 422
    assert bad_status.json()["detail"]["code"] == "AUTOMATION_TASK_INVALID"

    bad_schedule = _request(
        service,
        "POST",
        "/v1/automation/tasks",
        json={
            "name": "n",
            "prompt": "p",
            "schedule": {"type": "calendar", "cron": "0 9 * *"},
            "space_id": space_id,
        },
    )
    assert bad_schedule.status_code == 422
    assert bad_schedule.json()["detail"]["code"] == "AUTOMATION_SCHEDULE_INVALID"

    no_space = _request(
        service,
        "POST",
        "/v1/automation/tasks",
        json={
            "name": "n",
            "prompt": "p",
            "schedule": CALENDAR,
            "space_id": "sp-unknown",
        },
    )
    assert no_space.status_code == 422
    assert no_space.json()["detail"]["code"] == "AUTOMATION_SPACE_REQUIRED"

    empty_name = _request(
        service,
        "POST",
        "/v1/automation/tasks",
        json={"name": " ", "prompt": "p", "schedule": CALENDAR, "space_id": space_id},
    )
    assert empty_name.status_code == 422
    assert empty_name.json()["detail"]["code"] == "AUTOMATION_TASK_INVALID"
