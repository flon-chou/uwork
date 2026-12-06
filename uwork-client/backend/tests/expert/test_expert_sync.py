"""专家安装/使用/同步判据（T-b08；US-CLI-30/31/32；§4；SCENARIO-01~06）。

- 人设不落盘红验（GUARDRAIL-19）：安装/会话/同步/临时文件与日志全数据根扫描
  无人设正文（§4.2/§4.3）；
- fetch_detail：内存正文 TTL 10 分钟、304 且内存缺失→无条件重取、失败
  EXPERT_SYNC_FAILED 会话不启动（不降级不用过期缓存）；
- check_versions：>60s 批量轻校验；本地版本高于云端 EXPERT_DEFINITION_CONFLICT；
- 安装＝schema+绑定落 business_expert_install＋绑定补装（复用 T-b01）＋授权三态；
- 绑定补装完成前按未安装拒绝（CAPABILITY_NOT_INSTALLED）；
- 缺授权 CONNECTOR_AUTHORIZATION_MISSING＋徽标数据；卸载 disabled 留
  schema/绑定、purge 二次确认删记录。
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from uwork_kernel.expert.sync import (
    CONNECTOR_AUTHORIZATION_MISSING,
    EXPERT_DEFINITION_CONFLICT,
    EXPERT_SYNC_FAILED,
    ExpertSync,
    ExpertSyncError,
)

ACCOUNT = "qz4m2xk7ab3c"
EID = "expertaaaa222"
SKILL_S1 = "skillaaaa222"
CONN_C1 = "connaaaaa222"
PERSONA = "绝密人设正文-PERSONA-SENTINEL-8f3a"


class FakeCloud:
    """云端专家域替身：detail/schema/版本探测/制品下载。"""

    def __init__(self) -> None:
        self.gap_cids: set[str] = set()  # 补装不可达的能力（市场关闭模拟）
        self.definition_version = 3
        self.etag_counter = 0
        self.detail_calls: list[str | None] = []
        self.fail_detail = False
        self.version_check_calls = 0
        # H-2：市场制品签名面（补装路径带 signature 的替身）
        self.signing = Ed25519PrivateKey.generate()
        self.bindings = [
            {"kind": "skill", "capability_id": SKILL_S1, "compat_range": ">=1.0"},
            {"kind": "connector", "capability_id": CONN_C1, "compat_range": ">=1.0"},
        ]

    def detail(self, expert_id: str, etag: str | None) -> tuple[int, dict, str]:
        self.detail_calls.append(etag)
        if self.fail_detail:
            raise OSError("network down")
        self.etag_counter += 1
        etag_new = f'W/"v{self.definition_version}-{self.etag_counter}"'
        body = {
            "expert_id": expert_id,
            "name": "公文专家",
            "icon_url": None,
            "summary": "整理公文",
            "definition_version": self.definition_version,
            "definition_hash": "h" * 64,
            "bindings": self.bindings,
            "permissions": {"file_scope": ["workspace"]},
            "authorization_requirements": [
                {"capability_id": CONN_C1, "auth_kind": "oauth",
                 "key_ref": "uwork/connector/parse"}],
            "team_summary": None,
            "system_prompt": PERSONA,  # 人设正文（仅内存）
        }
        if etag is not None and etag.startswith(f'W/"v{self.definition_version}-'):
            return 304, {}, etag
        return 200, body, etag_new

    def version_check(self, pairs: list[dict]) -> list[dict]:
        self.version_check_calls += 1
        return [{"expert_id": pair["expert_id"],
                 "changed": pair["definition_version"] != self.definition_version,
                 "latest_version": self.definition_version} for pair in pairs]

    def archive(self, binding: dict) -> tuple[bytes, bytes]:
        cid = binding["capability_id"]
        if cid in self.gap_cids:
            raise OSError("market closed")
        kind = binding["kind"]
        import io

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("capability.json", json.dumps(
                {"capability_id": cid, "kind": kind, "version": "1.0.0",
                 "display_name": f"{kind}-{cid}"}))
            entry = "SKILL.md" if kind == "skill" else "connector.json"
            zf.writestr(entry, json.dumps({"mcp_type": "http", "url": "https://x"}))
        data = buf.getvalue()
        # H-2：随制品回签名（对 sha256 摘要签名，与云端 ArtifactSigner 同约定）
        return data, self.signing.sign(bytes.fromhex(hashlib.sha256(data).hexdigest()))


@pytest.fixture
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    account_dir = root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(root)
    cloud = FakeCloud()
    sync = ExpertSync(account_dir, cloud_detail=cloud.detail,
                      cloud_version_check=cloud.version_check,
                      cloud_archive=cloud.archive, data_root=root,
                      platform_public_key=(
                          cloud.signing.public_key().public_bytes_raw()),
                      credential_check=lambda ref: False)  # 未授权
    return root, account_dir, installer, cloud, sync


def _row(account_dir: Path, expert_id: str = EID) -> sqlite3.Row:
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.row_factory = sqlite3.Row
        return conn.execute(
            "SELECT * FROM business_expert_install WHERE expert_id=?"
            " AND deleted_at IS NULL", (expert_id,)).fetchone()


def _scan_data_root(root: Path, needle: str) -> list[Path]:
    return [p for p in root.rglob("*")
            if p.is_file() and needle.encode() in p.read_bytes()]


# —— SCENARIO-01：首次安装 ——


def test_scenario_01_first_install(env) -> None:
    root, account_dir, installer, cloud, sync = env
    report = sync.install(EID)
    row = _row(account_dir)
    assert row["status"] in ("pending_authorization", "installed")
    assert row["definition_version"] == 3
    assert json.loads(row["bindings_json"]) == cloud.bindings
    # s1/c1 按 §3.3 补装（复用 T-b01 阶段机）
    assert (root / "capabilities" / "skills" / SKILL_S1 / "SKILL.md").is_file()
    assert (root / "capabilities" / "connectors" / CONN_C1 / "connector.json").is_file()
    # c1 需 OAuth → 待授权三态
    statuses = {s["capability_id"]: s["state"]
                for s in report.authorization_statuses}
    assert statuses[CONN_C1] == "pending"
    # 人设不落盘（§4.2 红验·安装段）
    assert _scan_data_root(root, PERSONA) == []


# —— SCENARIO-02：人设改版（下一轮生效＋磁盘无人设） ——


def test_scenario_02_definition_change_next_round(env) -> None:
    root, _, _, cloud, sync = env
    sync.install(EID)
    cloud.definition_version = 4
    changes = sync.check_versions([(EID, 3)])
    assert changes[0]["changed"] is True
    detail = sync.fetch_detail(EID)  # 下一轮装配拉新 detail
    assert detail.body["definition_version"] == 4
    assert _scan_data_root(root, PERSONA) == []  # 磁盘扫描无人设正文


# —— SCENARIO-03：绑定新增→补装；补装前按未安装拒绝 ——


def test_scenario_03_new_binding_backfill(env) -> None:
    root, _, _, cloud, sync = env
    cloud.bindings = [cloud.bindings[0]]  # 首装只有 s1
    sync.install(EID)
    cloud.bindings = [cloud.bindings[0],
                      {"kind": "skill", "capability_id": "skillbbbb333",
                       "compat_range": ">=1.0"}]
    cloud.definition_version = 5
    sync.install(EID)  # 对账补装
    assert (root / "capabilities" / "skills" / "skillbbbb333" / "SKILL.md").is_file()
    # 补装完成前按未安装拒绝（负例：未装绑定的会话调用）
    cloud.bindings.append({"kind": "skill", "capability_id": "skillcccc444",
                           "compat_range": ">=1.0"})
    cloud.gap_cids.add("skillcccc444")  # 补装不可达→绑定照记
    sync.install(EID)  # 对账：c4 补装失败但绑定已记录
    with pytest.raises(ExpertSyncError) as ei:
        sync.assert_bindings_ready(EID)
    assert ei.value.code == "CAPABILITY_NOT_INSTALLED"


# —— SCENARIO-04：缺授权会话调用 ——


def test_scenario_04_missing_authorization(env) -> None:
    _, _, _, _, sync = env
    report = sync.install(EID)
    with pytest.raises(ExpertSyncError) as ei:
        sync.call_connector(EID, CONN_C1)  # 会话中调用未授权连接器
    assert ei.value.code == CONNECTOR_AUTHORIZATION_MISSING
    badges = {s["capability_id"]: s["state"]
              for s in report.authorization_statuses}
    assert badges[CONN_C1] == "pending"  # 「缺授权」徽标数据


# —— SCENARIO-05：断网→EXPERT_SYNC_FAILED 会话不启动 ——


def test_scenario_05_offline_session_not_started(env) -> None:
    _, _, _, cloud, sync = env
    sync.install(EID)
    cloud.fail_detail = True
    with pytest.raises(ExpertSyncError) as ei:
        sync.start_session(EID)
    assert ei.value.code == EXPERT_SYNC_FAILED


# —— SCENARIO-06：卸载 disabled 留 schema/绑定；purge 删记录 ——


def test_scenario_06_uninstall_and_purge(env) -> None:
    root, account_dir, _, _, sync = env
    sync.install(EID)
    sync.uninstall(EID)
    row = _row(account_dir)
    assert row["status"] == "disabled"  # schema/绑定保留
    assert json.loads(row["bindings_json"])
    assert (root / "capabilities" / "skills" / SKILL_S1 / "SKILL.md").is_file()  # 保留
    sync.purge(EID)
    assert _row(account_dir) is None or _row(account_dir)["deleted_at"]


# —— fetch_detail 内存语义（§4.3） ——


def test_fetch_detail_ttl_and_304_refetch(env) -> None:
    _, _, _, cloud, sync = env
    first = sync.fetch_detail(EID)
    assert cloud.detail_calls[-1] is None  # 首次无条件 200
    again = sync.fetch_detail(EID, etag=first.etag)
    assert cloud.detail_calls[-1] == first.etag  # 带条件头
    assert again.body["system_prompt"] == PERSONA  # 命中内存缓存
    # TTL 过期→重取（模拟 10 分钟后）
    sync._entries[EID].fetched_at -= 700
    sync.fetch_detail(EID, etag=first.etag)
    assert cloud.detail_calls[-1] is None  # 过期后无条件重取
    # 304 但内存缺失 → 无条件重取一次
    sync._entries.pop(EID)
    refetched = sync.fetch_detail(EID, etag=first.etag)
    assert refetched.body["system_prompt"] == PERSONA


def test_start_session_returns_persona_in_memory_only(env) -> None:
    root, _, _, _, sync = env
    sync.install(EID)
    detail = sync.start_session(EID)
    assert PERSONA in detail.body["system_prompt"]
    assert _scan_data_root(root, PERSONA) == []  # 全数据根扫描（含日志/临时）


# —— check_versions 窗口与冲突 ——


def test_check_versions_60s_window(env) -> None:
    _, _, _, cloud, sync = env
    sync.check_versions([(EID, 3)])
    calls_after_first = cloud.version_check_calls
    sync.check_versions([(EID, 3)])  # 60s 内→轻校验不重发
    assert cloud.version_check_calls == calls_after_first
    sync._last_version_check -= 61
    sync.check_versions([(EID, 3)])
    assert cloud.version_check_calls == calls_after_first + 1


def test_local_higher_than_cloud_conflict(env) -> None:
    _, account_dir, _, cloud, sync = env
    sync.install(EID)  # 本地 definition_version=3
    cloud.definition_version = 2  # 云端版本反而低
    with pytest.raises(ExpertSyncError) as ei:
        sync.check_versions([(EID, 3)])
    assert ei.value.code == EXPERT_DEFINITION_CONFLICT


def test_authorized_connector_call_passes(env) -> None:
    _, _, _, _, sync = env
    sync.install(EID)
    sync._credential_check = lambda ref: True
    assert sync.call_connector(EID, CONN_C1) is True  # 补授权后当轮即恢复
