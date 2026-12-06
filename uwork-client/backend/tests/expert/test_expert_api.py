"""专家域端点判据（§4.9：GET /v1/experts、install/uninstall/purge、version-check）。

端点层只做参数与错误码映射，同步器本体判据在 test_expert_sync.py；
此处覆盖五端点成功路径与 503（同步失败）/409（定义冲突）两条错误码映射。
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.expert import test_expert_sync
from tests.expert.test_expert_sync import EID
from uwork_kernel.api.expert import build_experts_router
from uwork_kernel.expert.sync import (
    EXPERT_DEFINITION_CONFLICT,
    EXPERT_SYNC_FAILED,
)

env = test_expert_sync.env  # 复用同步器夹具（FakeCloud＋ExpertSync 装配）


def _client(case) -> TestClient:
    sync = case[4]
    app = FastAPI()
    app.include_router(build_experts_router(sync))
    return TestClient(app)


def test_endpoints_install_list_version_check_uninstall_purge(env) -> None:
    client = _client(env)

    assert client.get("/v1/experts").json() == {"experts": []}

    installed = client.post(f"/v1/experts/{EID}/install")
    assert installed.status_code == 200, installed.text
    report = installed.json()
    assert report["expert_id"] == EID
    assert report["definition_version"] == 3
    assert "backfilled" in report and "authorization_statuses" in report

    listed = client.get("/v1/experts").json()["experts"]
    assert [item["expert_id"] for item in listed] == [EID]

    checked = client.post(
        "/v1/experts/version-check",
        json={"pairs": [{"expert_id": EID, "definition_version": 1}]},
    )
    assert checked.status_code == 200, checked.text
    assert checked.json()["changes"] == [
        {"expert_id": EID, "changed": True, "latest_version": 3}
    ]

    uninstalled = client.post(f"/v1/experts/{EID}/uninstall")
    assert uninstalled.status_code == 200, uninstalled.text
    assert uninstalled.json() == {"expert_id": EID, "status": "disabled"}

    purged = client.post(f"/v1/experts/{EID}/purge")
    assert purged.status_code == 200, purged.text
    assert purged.json() == {"expert_id": EID, "purged": True}


def test_install_sync_failure_maps_503(env) -> None:
    cloud = env[3]
    cloud.fail_detail = True

    response = _client(env).post(f"/v1/experts/{EID}/install")

    assert response.status_code == 503, response.text
    assert response.json()["detail"]["code"] == EXPERT_SYNC_FAILED


def test_version_check_local_higher_than_cloud_maps_409(env) -> None:
    cloud = env[3]
    client = _client(env)
    assert client.post(f"/v1/experts/{EID}/install").status_code == 200
    cloud.definition_version = 1  # 云端回退：本地 3 高于云端 1

    response = client.post(
        "/v1/experts/version-check",
        json={"pairs": [{"expert_id": EID, "definition_version": 3}]},
    )

    assert response.status_code == 409, response.text
    assert response.json()["detail"]["code"] == EXPERT_DEFINITION_CONFLICT
