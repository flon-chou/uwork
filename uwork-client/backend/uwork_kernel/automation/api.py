"""``/v1/automation`` 端点面（§10.10；票据门后）。"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict

from uwork_kernel.automation.errors import STATUS_BY_CODE, AutomationError
from uwork_kernel.automation.schedule_text import schedule_text
from uwork_kernel.automation.service import AutomationService
from uwork_kernel.automation.store import DefinitionRow, OccurrenceRow
from uwork_kernel.automation.templates import template_views
from uwork_kernel.platform.errors import error_to_http


class CreateTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    prompt: str | None = None
    schedule: dict[str, Any] | None = None
    space_id: str | None = None
    enabled: bool = True
    source: str = "blank"


class UpdateTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    prompt: str | None = None
    schedule: dict[str, Any] | None = None
    space_id: str | None = None
    enabled: bool | None = None


class DeleteTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: bool | None = None


class RerunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    occurrence_id: str | None = None
    idempotency_id: str | None = None


def _guard[T](call: Callable[[], T]) -> T:
    try:
        return call()
    except AutomationError as exc:
        raise error_to_http(exc, STATUS_BY_CODE) from exc


def definition_view(row: DefinitionRow) -> dict[str, Any]:
    """任务定义视图（§10.10）：界面只显示 schedule_text，不显示原始设置。"""
    return {
        "id": row.id,
        "name": row.name,
        "prompt": row.prompt,
        "schedule": row.schedule,
        "schedule_text": schedule_text(row.schedule),
        "space_id": row.space_id,
        "enabled": row.enabled,
        "revision": row.revision,
        "next_due_at": row.next_due_at,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def occurrence_view(row: OccurrenceRow) -> dict[str, Any]:
    """执行记录视图（§10.10）：不返回触发键与指令快照。"""
    return {
        "id": row.id,
        "trigger_type": row.trigger_type,
        "planned_at": row.planned_at,
        "started_at": row.started_at,
        "finished_at": row.finished_at,
        "status": row.status,
        "session_id": row.session_id,
        "rerun_of": row.rerun_of,
        "missed_count": row.missed_count,
        "covered_from": row.covered_from,
        "covered_through": row.covered_through,
        "report": row.report,
    }


def build_automation_router(service: AutomationService) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/automation/tasks")
    def list_tasks(include_deleted: bool = False) -> dict[str, Any]:
        return _guard(
            lambda: {
                "tasks": [
                    definition_view(row)
                    for row in service.list_tasks(include_deleted=include_deleted)
                ]
            }
        )

    @router.post("/v1/automation/tasks", status_code=201)
    def create_task(body: CreateTaskRequest) -> dict[str, Any]:
        return _guard(
            lambda: definition_view(
                service.create_task(
                    name=body.name,
                    prompt=body.prompt,
                    schedule=body.schedule,
                    space_id=body.space_id,
                    enabled=body.enabled,
                    source=body.source,
                )
            )
        )

    @router.patch("/v1/automation/tasks/{task_id}")
    def update_task(task_id: str, body: UpdateTaskRequest) -> dict[str, Any]:
        return _guard(
            lambda: definition_view(
                service.update_task(
                    task_id,
                    name=body.name,
                    prompt=body.prompt,
                    schedule=body.schedule,
                    space_id=body.space_id,
                    enabled=body.enabled,
                )
            )
        )

    @router.delete("/v1/automation/tasks/{task_id}", status_code=204)
    def delete_task(task_id: str, body: DeleteTaskRequest) -> Response:
        _guard(lambda: service.delete_task(task_id, confirm=body.confirm))
        return Response(status_code=204)

    @router.get("/v1/automation/tasks/{task_id}/occurrences")
    def list_occurrences(
        task_id: str, limit: int = 50, offset: int = 0
    ) -> dict[str, Any]:
        def call() -> dict[str, Any]:
            rows, total = service.list_occurrences(task_id, limit=limit, offset=offset)
            return {
                "occurrences": [occurrence_view(row) for row in rows],
                "total": total,
            }

        return _guard(call)

    @router.post("/v1/automation/tasks/{task_id}/rerun")
    def rerun(task_id: str, body: RerunRequest) -> dict[str, Any]:
        return _guard(
            lambda: occurrence_view(
                service.rerun(
                    task_id,
                    occurrence_id=body.occurrence_id,
                    idempotency_id=body.idempotency_id,
                )
            )
        )

    @router.get("/v1/automation/templates")
    def templates() -> dict[str, Any]:
        return _guard(lambda: {"templates": template_views()})

    return router
