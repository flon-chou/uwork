"""迁移向导端点判据（§3.18：GET scan／POST import）。

端点层只做扫描报告与导入报告的序列化；扫描/导入语义判据在
test_migration_import.py。此处覆盖默认旧根解析、origin=migration 标记与
不可导入项的 failed 明细。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from tests.capability.test_migration_import import _make_legacy
from uwork_kernel.api.migration import build_migration_router
from uwork_kernel.capability import legacy_import
from uwork_kernel.capability.legacy_import import MIGRATION_ORIGIN_REF


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    legacy = tmp_path / "dot-workdeck"
    _make_legacy(legacy)
    # 端点用缺省旧根（Path.home() / DEFAULT_LEGACY_ROOT）：绝对路径右操作数覆盖
    monkeypatch.setattr(legacy_import, "DEFAULT_LEGACY_ROOT", str(legacy))
    app = FastAPI()
    app.include_router(build_migration_router(data_root))
    return TestClient(app)


def test_scan_endpoint_reports_items_reinstall_and_residue(client: TestClient) -> None:
    body = client.get("/v1/capabilities/migration/scan").json()

    by_path = {item["legacy_path"]: item for item in body["items"]}
    assert by_path["skills/gongwen"]["kind"] == "skill"
    assert by_path["skills/gongwen"]["compatible"] is True
    assert "connectors/legacy-conn" in by_path
    assert [item["legacy_path"] for item in body["reinstall"]] == ["skills/broken"]
    assert body["skipped_residue"] == ["skills-cache"]


def test_import_endpoint_marks_origin_migration_and_reports_failed(
    client: TestClient,
) -> None:
    scan = client.get("/v1/capabilities/migration/scan").json()
    skill_id = next(
        item["id"] for item in scan["items"] if item["legacy_path"] == "skills/gongwen"
    )

    body = client.post(
        "/v1/capabilities/migration/import", json={"ids": [skill_id, "不存在"]}
    ).json()

    assert len(body["imported"]) == 1
    entry = body["imported"][0]
    assert entry["legacy_path"] == "skills/gongwen"
    assert entry["origin"] == "migration"
    assert entry["badge"] == MIGRATION_ORIGIN_REF
    assert body["failed"] == ["不存在"]
    assert body["skipped"] == []
