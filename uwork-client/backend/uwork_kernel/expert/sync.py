"""专家安装/使用/同步（T-b08；US-CLI-30/31/32；§4 全域）。

§4 头硬约束：定义经 API 实时拉取；安装只落 schema＋绑定；人设正文不落盘
（内存 TTL 10 分钟）；拉取失败不降级（EXPERT_SYNC_FAILED 会话不启动）；304
但内存缺失→无条件重取。fetch_detail 内存缓存＋start_session 会话入口；
check_versions >60s 批量轻校验＋本地高于云端 EXPERT_DEFINITION_CONFLICT；
install＝schema/绑定落库＋绑定补装（复用 T-b01，补装未完成按
CAPABILITY_NOT_INSTALLED 拒绝）＋授权三态（缺授权
CONNECTOR_AUTHORIZATION_MISSING）；uninstall disabled 留 schema/绑定；purge
删记录。拒绝经 logging 留审计痕迹（本地无审计表，不私建）。端点层与默认
云端通道在 expert_api（P-1 触 400 拆出）。
"""

from __future__ import annotations

import json
import logging
import secrets
import sqlite3
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from uwork_kernel.installer.core import (
    CAPABILITY_NOT_INSTALLED,
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.platform.db import connect_db, tx_db
from uwork_kernel.platform.errors import CodeMessageError
from uwork_kernel.platform.safe_log import safe_error_name, safe_stack_frames

EXPERT_SYNC_FAILED = "EXPERT_SYNC_FAILED"
EXPERT_NOT_FOUND = "EXPERT_NOT_FOUND"
EXPERT_DEFINITION_CONFLICT = "EXPERT_DEFINITION_CONFLICT"
CONNECTOR_AUTHORIZATION_MISSING = "CONNECTOR_AUTHORIZATION_MISSING"

__all__ = [  # 域错误码与类型面（expert_api 消费）
    "CAPABILITY_NOT_INSTALLED", "CONNECTOR_AUTHORIZATION_MISSING",
    "EXPERT_DEFINITION_CONFLICT", "EXPERT_NOT_FOUND", "EXPERT_SYNC_FAILED",
    "ExpertSync", "ExpertSyncError",
]

PERSONA_TTL_SECONDS = 600.0  # §4.2：TTL 10 分钟无使用即释放
VERSION_CHECK_WINDOW = 60.0  # §4.3：每轮前距上次校验 >60s 才批量探测

CloudDetail = Callable[[str, str | None], tuple[int, dict[str, object], str]]
CloudVersionCheck = Callable[[list[dict[str, object]]], list[dict[str, object]]]
# H-2：市场补装制品下载同时回签名（archive 字节，Ed25519 签名；无签名＝None）
CloudArchive = Callable[[dict[str, object]], tuple[bytes, bytes | None]]
CredentialCheck = Callable[[str], bool]

_AUDIT = logging.getLogger(__name__)


class ExpertSyncError(CodeMessageError):
    """专家域产品错误（code 为登记错误码）。"""


@dataclass
class Detail:
    """detail 结果（body 含人设正文——仅内存生命周期，绝不写盘）。"""
    body: dict[str, object]
    etag: str


@dataclass
class _Entry:
    body: dict[str, object]
    etag: str
    fetched_at: float


@dataclass
class InstallReport:
    expert_id: str
    definition_version: int
    status: str
    backfilled: list[str] = field(default_factory=list)
    authorization_statuses: list[dict[str, object]] = field(default_factory=list)


class ExpertSync:
    """专家同步器（账号级；云端通道与钥匙串桥全部可注入）。"""

    def __init__(self, account_dir: Path, *,
                 cloud_detail: CloudDetail | None = None,
                 cloud_version_check: CloudVersionCheck | None = None,
                 cloud_archive: CloudArchive | None = None,
                 credential_check: CredentialCheck | None = None,
                 data_root: Path | None = None,
                 platform_public_key: bytes | None = None) -> None:
        self.account_dir = account_dir
        self._cloud_detail = cloud_detail or _offline_detail_stub
        self._cloud_version_check = (
            cloud_version_check or _offline_version_check_stub)
        self._cloud_archive = cloud_archive
        self._credential_check = credential_check
        self._installer = (
            CapabilityInstaller(data_root, platform_public_key=platform_public_key)
            if data_root is not None else None)
        self._entries: dict[str, _Entry] = {}
        self._last_version_check = 0.0

    # —— 拉取与内存缓存（§4.3） ——

    def fetch_detail(self, expert_id: str, etag: str | None = None) -> Detail:
        """拉取 detail：内存有效＋同 etag 可带条件头；304 内存缺失→无条件重取。"""
        entry = self._entries.get(expert_id)
        fresh = entry is not None and (time.monotonic() - entry.fetched_at
                                       < PERSONA_TTL_SECONDS)
        headers_etag = etag if fresh else None
        try:
            status, body, new_etag = self._cloud_detail(expert_id, headers_etag)
        except (OSError, ValueError) as exc:
            raise ExpertSyncError(
                EXPERT_SYNC_FAILED,
                f"专家定义拉取失败（不使用过期缓存，会话不启动）：{exc}") from exc
        if status == 304:
            if fresh and entry is not None:
                return Detail(entry.body, entry.etag)
            # 304 但内存缺失/过期：去条件头无条件重取一次（§4.3）
            try:
                status, body, new_etag = self._cloud_detail(expert_id, None)
            except (OSError, ValueError) as exc:
                raise ExpertSyncError(
                    EXPERT_SYNC_FAILED, f"专家定义重取失败：{exc}") from exc
            if status != 200:
                raise ExpertSyncError(
                    EXPERT_SYNC_FAILED, f"专家定义重取未得 200：{status}")
        if status != 200:
            if status == 404:
                raise ExpertSyncError(EXPERT_NOT_FOUND, f"专家不存在：{expert_id}")
            raise ExpertSyncError(
                EXPERT_SYNC_FAILED, f"专家定义拉取失败：HTTP {status}")
        self._entries[expert_id] = _Entry(body, new_etag, time.monotonic())
        return Detail(body, new_etag)

    def start_session(self, expert_id: str) -> Detail:
        """会话装配入口：人设仅驻内存（经官方 on_system_prompt 注入由装配层）。"""
        return self.fetch_detail(expert_id)

    def check_versions(
        self, pairs: list[tuple[str, int]],
    ) -> list[dict[str, object]]:
        """>60s 批量轻校验（窗口内不重发）；本地高于云端→冲突。"""
        now = time.monotonic()
        if now - self._last_version_check < VERSION_CHECK_WINDOW:
            return []  # 60s 窗口内轻校验不重发（§4.3）
        self._last_version_check = now
        payload: list[dict[str, object]] = [
            {"expert_id": eid, "definition_version": version}
            for eid, version in pairs]
        try:
            changes = self._cloud_version_check(payload)
        except (OSError, ValueError) as exc:
            raise ExpertSyncError(
                EXPERT_SYNC_FAILED, f"批量版本探测失败：{exc}") from exc
        local = dict(pairs)
        for change in changes:
            latest_raw = change.get("latest_version", 0)
            latest = latest_raw if isinstance(latest_raw, int) else 0
            if local.get(str(change["expert_id"]), 0) > latest:
                raise ExpertSyncError(
                    EXPERT_DEFINITION_CONFLICT,
                    f"本地定义版本高于云端（服务端数据异常）：{change['expert_id']}")
        return changes

    # —— 安装/对账（§4.4） ——

    def install(self, expert_id: str) -> InstallReport:
        detail = self.fetch_detail(expert_id)
        body = detail.body
        backfilled: list[str] = []
        raw_bindings = body.get("bindings", [])
        bindings = [dict(b) for b in raw_bindings] if isinstance(raw_bindings, list) else []
        installed_dirs = self._installed_skills()
        for binding in bindings:
            cid = str(binding.get("capability_id", ""))
            if cid and cid not in installed_dirs:
                try:
                    self._backfill(binding)
                except (OSError, ExpertSyncError) as exc:
                    # 补装关闭/失败：绑定照记，调用按未安装拒绝（§4.4 手动安装提示）
                    _AUDIT.warning(
                        "专家绑定补装未完成 expert=%s capability=%s error=%s stack=%s",
                        expert_id, cid, safe_error_name(exc), safe_stack_frames(exc),
                    )
                    continue
                backfilled.append(cid)
        statuses = self._authorization_statuses(body)
        status = ("pending_authorization"
                  if any(item["state"] != "authorized" for item in statuses)
                  else "installed")
        now = _utc_now()
        with tx_db(self.account_dir / "platform.db") as conn:
            existing = conn.execute(
                "SELECT id FROM business_expert_install WHERE expert_id=?"
                " AND deleted_at IS NULL", (expert_id,)).fetchone()
            values = (str(body.get("name", expert_id)),
                      body.get("icon_url"), str(body.get("summary", "")),
                      _as_int(body.get("definition_version")),
                      str(body.get("definition_hash", "")),
                      json.dumps(bindings, ensure_ascii=False),
                      json.dumps(body.get("permissions", {}),
                                 ensure_ascii=False),
                      json.dumps(body.get("authorization_requirements", []),
                                 ensure_ascii=False),
                      json.dumps(body.get("team_summary"), ensure_ascii=False)
                      if body.get("team_summary") else None,
                      status)
            if existing is None:
                conn.execute(
                    "INSERT INTO business_expert_install"
                    " (id, expert_id, name, icon_url, summary,"
                    "  definition_version, definition_hash, bindings_json,"
                    "  permissions_json, authorization_requirements_json,"
                    "  team_summary_json, status, installed_at, updated_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (_new_id(), expert_id, *values, now, now))
            else:
                conn.execute(
                    "UPDATE business_expert_install SET name=?, icon_url=?,"
                    " summary=?, definition_version=?, definition_hash=?,"
                    " bindings_json=?, permissions_json=?,"
                    " authorization_requirements_json=?, team_summary_json=?,"
                    " status=?, updated_at=? WHERE expert_id=? AND deleted_at"
                    " IS NULL", (*values, now, expert_id))
        return InstallReport(expert_id, _as_int(body.get("definition_version")),
                             status, backfilled, statuses)

    def assert_bindings_ready(self, expert_id: str) -> None:
        """绑定补装完成前按未安装拒绝（SCENARIO-03/REQ-CAPABILITY-05）。"""
        row = self._row(expert_id)
        if row is None:
            raise ExpertSyncError(EXPERT_NOT_FOUND, f"专家未安装：{expert_id}")
        installed = self._installed_skills()
        missing = [str(item.get("capability_id"))
                   for item in json.loads(str(row["bindings_json"]))
                   if str(item.get("capability_id")) not in installed]
        if missing:
            raise ExpertSyncError(
                CAPABILITY_NOT_INSTALLED,
                f"专家绑定能力补装完成前按未安装拒绝：{','.join(missing)}")

    def call_connector(self, expert_id: str, capability_id: str) -> bool:
        """会话中调用连接器：缺授权明确报错（§4.6，不静默降级）。"""
        for item in self._authorization_statuses(self._row_body(expert_id)):
            if item["capability_id"] == capability_id and item["state"] != "authorized":
                _AUDIT.warning("专家连接器调用被拒（缺授权）：%s/%s state=%s",
                               expert_id, capability_id, item["state"])
                raise ExpertSyncError(
                    CONNECTOR_AUTHORIZATION_MISSING,
                    f"连接器缺授权（补授权后当轮即恢复）：{capability_id}")
        return True

    def uninstall(self, expert_id: str) -> None:
        """卸载＝disabled 留 schema/绑定（§4.7）；绑定能力一律保留。"""
        with tx_db(self.account_dir / "platform.db") as conn:
            updated = conn.execute(
                "UPDATE business_expert_install SET status='disabled',"
                " updated_at=? WHERE expert_id=? AND deleted_at IS NULL",
                (_utc_now(), expert_id)).rowcount
        if updated == 0:
            raise ExpertSyncError(EXPERT_NOT_FOUND, f"专家未安装：{expert_id}")
        self._entries.pop(expert_id, None)  # 释放内存正文

    def purge(self, expert_id: str) -> None:
        """purge（界面二次确认后）：删记录并释放引用。"""
        with tx_db(self.account_dir / "platform.db") as conn:
            conn.execute(
                "UPDATE business_expert_install SET deleted_at=?, status="
                "'disabled' WHERE expert_id=? AND deleted_at IS NULL",
                (_utc_now(), expert_id))
        self._entries.pop(expert_id, None)

    def list_installed(self) -> list[dict[str, object]]:
        with connect_db(self.account_dir / "platform.db") as conn:
            conn.row_factory = sqlite3.Row
            rows = conn.execute(
                "SELECT expert_id, name, summary, definition_version, status,"
                " bindings_json, authorization_requirements_json FROM"
                " business_expert_install WHERE deleted_at IS NULL"
                " ORDER BY installed_at").fetchall()
        result: list[dict[str, object]] = []
        for row in rows:
            statuses = self._authorization_statuses({
                "authorization_requirements":
                    json.loads(str(row["authorization_requirements_json"]))})
            result.append({
                "expert_id": str(row["expert_id"]), "name": str(row["name"]),
                "summary": str(row["summary"]),
                "definition_version": int(row["definition_version"]),
                "status": str(row["status"]),
                "bindings": json.loads(str(row["bindings_json"])),
                "authorization_statuses": statuses,
            })
        return result

    # —— 内部设施 ——

    def _row(self, expert_id: str) -> sqlite3.Row | None:
        with connect_db(self.account_dir / "platform.db") as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute(
                "SELECT * FROM business_expert_install WHERE expert_id=?"
                " AND deleted_at IS NULL", (expert_id,)).fetchone()
        from typing import cast

        return None if row is None else cast(sqlite3.Row, row)

    def _row_body(self, expert_id: str) -> dict[str, object]:
        row = self._row(expert_id)
        if row is None:
            raise ExpertSyncError(EXPERT_NOT_FOUND, f"专家未安装：{expert_id}")
        return {"authorization_requirements":
                json.loads(str(row["authorization_requirements_json"])),
                "definition_version": int(row["definition_version"]),
                "definition_hash": str(row["definition_hash"]),
                "bindings": json.loads(str(row["bindings_json"]))}

    def _installed_skills(self) -> set[str]:
        found: set[str] = set()
        bases = [self.account_dir]
        if self._installer is not None:
            bases.append(self._installer.data_root)
        for base in bases:
            skills_root = base / "capabilities" / "skills"
            if skills_root.is_dir():
                found.update(entry.name for entry in skills_root.iterdir()
                             if entry.is_dir())
        return found

    def _backfill(self, binding: dict[str, object]) -> None:
        """绑定补装（复用 T-b01 阶段机；云端制品经注入通道下载入 cache/）。

        H-2：市场补装路径带 signature（云通道随制品回签名；缺签在阶段机
        fail-closed 拒 ``CAPABILITY_SIGNATURE_REQUIRED``）。
        """
        if self._installer is None or self._cloud_archive is None:
            return
        data, signature = self._cloud_archive(binding)
        cid = str(binding["capability_id"])
        staging = self._installer.data_root / "cache" / "custom-staging"
        staging.mkdir(parents=True, exist_ok=True)
        archive = staging / f"binding-{cid}-{secrets.token_hex(4)}.zip"
        archive.write_bytes(data)
        try:
            self._installer.install(archive, cid, "marketplace", signature=signature)
        except InstallError as exc:
            if exc.code != "CAPABILITY_SAME_VERSION":
                raise ExpertSyncError(exc.code, exc.message) from exc

    def _authorization_statuses(
        self, body: dict[str, object],
    ) -> list[dict[str, object]]:
        """授权三态（§4.6）：待授权/已授权/失效——经 keychain 桥注入校验。"""
        statuses: list[dict[str, object]] = []
        raw_requirements = body.get("authorization_requirements", [])
        for item in raw_requirements if isinstance(raw_requirements, list) else []:
            key_ref = str(item.get("key_ref", "")) if isinstance(item, dict) else ""
            if self._credential_check is None:
                state = "pending"
            else:
                state = "authorized" if self._credential_check(key_ref) else "pending"
            statuses.append({"capability_id": str(item.get("capability_id", "")),
                             "auth_kind": str(item.get("auth_kind", "")),
                             "state": state})
        return statuses


def _offline_detail_stub(expert_id: str,
                        etag: str | None) -> tuple[int, dict[str, object], str]:
    raise OSError("云端通道未接线")


def _offline_version_check_stub(
    pairs: list[dict[str, object]],
) -> list[dict[str, object]]:
    raise OSError("云端通道未接线")


def _as_int(value: object) -> int:
    return value if isinstance(value, int) else 0


def _utc_now() -> str:
    from datetime import UTC, datetime

    return datetime.now(UTC).isoformat()


def _new_id() -> str:
    import string

    return "".join(secrets.choice(string.ascii_lowercase + "234567")
                   for _ in range(12))
