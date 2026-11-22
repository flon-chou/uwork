"""安装器核心（T-b01；US-CLI-36/38；§3.3.1/§3.3.3/§3.5）。

阶段机 ``downloading → verifying → staging → installing → committed``（§3.3.3
唯一阶段真源）：operation 先持久化（意图事务内取得安装互斥＋建/关联安装行），
每次磁盘变更前先落阶段；同卷 rename 切换（staging 与目标同在数据根内），
更新保留旧版备份直到 SQL 提交后回收。rename 与 SQL 非同一事务，靠 §3.7 恢复
协议收敛（对账器随 T-b05 落位）；随目录落位的 ``uwork-install.json`` 逐文件清单
（§3.3.1）为解包复验依据。三防与验签在 InstallerGuard 单点；§3.18 端点面在
installer_api（P-1 触 400 行上限拆出）。
"""

from __future__ import annotations

import contextlib
import json
import os
import secrets
import shutil
import sqlite3
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

from uwork_kernel.db import init_install_db
from uwork_kernel.installer_guard import (
    CAPABILITY_MANIFEST_INVALID,
    GuardViolation,
    InstallerGuard,
    sha256_file,
)

# —— 错误码（登记见 §3.3.1 错误码段；复用 §3.17/§3.5/§4.10） ——
CAPABILITY_SAME_VERSION = "CAPABILITY_SAME_VERSION"
CAPABILITY_OPERATION_IN_PROGRESS = "CAPABILITY_OPERATION_IN_PROGRESS"
CAPABILITY_INSTALL_SWITCH_FAILED = "CAPABILITY_INSTALL_SWITCH_FAILED"
CAPABILITY_ARCHIVE_LOCATION_INVALID = "CAPABILITY_ARCHIVE_LOCATION_INVALID"
CAPABILITY_NOT_INSTALLED = "CAPABILITY_NOT_INSTALLED"

KIND_TO_DIR = {"skill": "skills", "connector": "connectors", "plugin": "plugins"}
ORIGINS = frozenset(
    {"marketplace", "organization", "custom", "agent_created", "plugin_component", "migration"}
)
INSTALL_MANIFEST_FILENAME = "uwork-install.json"
_SHORT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
# 崩溃注入点（§3.7 验收「各阶段前后注入崩溃」的测试缝；产品路径不使用）
CRASH_POINTS = ("after_intent", "after_verify", "after_stage",
                "after_backup", "after_switch", "after_commit")


@dataclass(frozen=True)
class InstallResult:
    """安装/更新/卸载结果（§3.18 端点响应体）。"""
    install_id: str
    capability_id: str
    kind: str
    version: str
    origin: str
    status: str
    directory: str
    archive_sha256: str


class InstallError(Exception):
    """安装域产品错误（code 为登记错误码，message 中文提示）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _utc_now() -> str:
    return datetime.now(UTC).isoformat()


def _new_id() -> str:
    return "".join(secrets.choice(_SHORT_ID_ALPHABET) for _ in range(12))


class CapabilityInstaller:
    """能力安装器（scope=device → install.db；scope=account → platform.db）。

    guard 可注入（三防阈值定制）；before_install 钩子供安装前对账接线
    （§3.7「每次安装前触发」，T-b05）；platform_public_key 为市场制品
    Ed25519 验签公钥（未配置＝跳过验签并如实上报，不虚构通过）。
    """

    def __init__(self, data_root: Path, *, scope: str = "device",
                 account_dir: Path | None = None,
                 guard: InstallerGuard | None = None,
                 before_install: Callable[[], None] | None = None,
                 platform_public_key: bytes | None = None,
                 crash_hooks: Mapping[str, Callable[[], None]] | None = None) -> None:
        if scope not in ("device", "account"):
            raise ValueError(f"非法安装域：{scope!r}")
        self.data_root = data_root
        self.scope = scope
        self.account_dir = account_dir
        if scope == "account":
            if account_dir is None:
                raise ValueError("账号域安装须提供 account_dir")
            self._base_dir = account_dir
            self._db_path = account_dir / "platform.db"
        else:
            self._base_dir = data_root
            self._db_path = data_root / "install.db"
            init_install_db(data_root)  # 无账号上下文时设备库自举（幂等）
        self._guard = guard if guard is not None else InstallerGuard()
        self._before_install = before_install
        self._platform_public_key = platform_public_key
        self._crash_hooks = crash_hooks or {}

    @property
    def platform_public_key(self) -> bytes | None:
        """市场制品 Ed25519 验签公钥（插件安装器等复用；未配置＝跳过验签）。"""
        return self._platform_public_key

    @property
    def base_dir(self) -> Path:
        """安装域基目录（设备=数据根；账号=账号目录）——视图层拼接 directory 用。"""
        return self._base_dir

    def db_connect(self) -> sqlite3.Connection:
        """只读视图/对账器共用连接（PRAGMA 与产品写入一致）。"""
        return self._connect()

    # —— 产品接口 ——

    def install(self, archive: Path, capability_id: str, origin: str, *,
                 expected_sha256: str | None = None,
                 signature: bytes | None = None,
                 origin_ref: str | None = None) -> InstallResult:
        """安装（既有活跃安装行时自动按更新语义：先装新版再切流量，§3.3.1）。"""
        return self._run(archive, capability_id, origin, operation_type="install",
                         expected_sha256=expected_sha256, signature=signature,
                         require_existing=False, origin_ref=origin_ref)

    def update(self, archive: Path, capability_id: str, origin: str, *,
               expected_sha256: str | None = None,
               signature: bytes | None = None,
               origin_ref: str | None = None) -> InstallResult:
        """更新：同版本拒绝；失败回退旧版（§3.3.3/US-CLI-38）。"""
        return self._run(archive, capability_id, origin, operation_type="update",
                         expected_sha256=expected_sha256, signature=signature,
                         require_existing=True, origin_ref=origin_ref)

    def uninstall(self, capability_id: str) -> InstallResult:
        """卸载：先持久化 operation，再移备份位、写 uninstalled、确认回收（§3.9）。"""
        with contextlib.closing(self._connect()) as conn:
            with conn:
                self._assert_no_active_operation(conn, capability_id)
                row = self._load_active(conn, capability_id)
                if row is None:
                    raise InstallError(CAPABILITY_NOT_INSTALLED, f"能力未安装：{capability_id}")
                install_id, directory = str(row["id"]), str(row["directory"])
                version, sha, kind, row_origin = (str(row["version"]),
                                                  str(row["archive_sha256"]),
                                                  str(row["kind"]), str(row["origin"]))
                op_id = _new_id()
                staging_root = self._staging_root(op_id)
                self._insert_operation(
                    conn, op_id=op_id, install_id=install_id, capability_id=capability_id,
                    operation_type="uninstall", stage="staging", target_version=version,
                    target_archive_sha256=sha, previous_version=version,
                    previous_archive_sha256=sha, target_path=directory,
                    staging_path=str(staging_root / "backup"),
                )
        target = self._base_dir / directory
        staging_root.mkdir(parents=True, exist_ok=True)
        if target.exists():
            os.rename(target, staging_root / "backup")  # 先持久化 operation 后改磁盘
        with contextlib.closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    "UPDATE business_capability_install SET status='uninstalled'"
                    " WHERE id=?", (install_id,))
                self._update_operation(op_id, "committed", conn=conn)
        shutil.rmtree(staging_root, ignore_errors=True)  # 终态后确认回收
        return InstallResult(install_id, capability_id, kind, version, row_origin,
                             "uninstalled", str(target), sha)

    # —— 阶段机主体 ——

    def _run(
        self,
        archive: Path,
        capability_id: str,
        origin: str,
        *,
        operation_type: str,
        expected_sha256: str | None,
        signature: bytes | None,
        require_existing: bool,
        origin_ref: str | None = None,
    ) -> InstallResult:
        if self._before_install is not None:
            self._before_install()  # §3.7：每次安装前对账（T-b05 接线）
        if origin not in ORIGINS:
            raise ValueError(f"非法安装来源：{origin!r}")
        archive = Path(archive)
        if not archive.is_file():
            raise InstallError("CAPABILITY_ARCHIVE_INVALID", f"制品文件不存在：{archive}")
        digest = sha256_file(archive)
        try:  # 轻量清单窥探（占位行 kind/version；三防扫描仍归 verifying）
            peeked = self._guard.peek_manifest(archive)
        except GuardViolation as exc:
            raise InstallError(exc.code, exc.message) from exc
        if peeked.capability_id != capability_id:
            raise InstallError(
                CAPABILITY_MANIFEST_INVALID,
                f"清单 capability_id 与请求不符：{peeked.capability_id}≠{capability_id}")
        # —— 意图事务：安装互斥＋占位/关联安装行＋operation 先持久化（downloading）——
        with contextlib.closing(self._connect()) as conn:
            with conn:
                conn.execute("BEGIN IMMEDIATE")
                self._assert_no_active_operation(conn, capability_id)
                existing = self._load_active(conn, capability_id)
                if existing is not None and not require_existing:
                    operation_type = "update"  # 既有安装自动走更新语义
                if existing is None and require_existing:
                    raise InstallError(CAPABILITY_NOT_INSTALLED,
                                       f"能力未安装，无从更新：{capability_id}")
                install_id = str(existing["id"]) if existing is not None else _new_id()
                if existing is None:
                    conn.execute(
                        "INSERT INTO business_capability_install"
                        " (id, capability_id, kind, version, origin, origin_ref,"
                        "  scope, status, directory, archive_sha256, installed_at)"
                        " VALUES (?, ?, ?, ?, ?, ?, ?, 'uninstalled', '', ?, ?)",
                        (install_id, capability_id, peeked.kind, peeked.version,
                         origin, origin_ref, self.scope, digest, _utc_now()))
                op_id = _new_id()
                staging_root = self._staging_root(op_id)
                self._insert_operation(
                    conn, op_id=op_id, install_id=install_id, capability_id=capability_id,
                    operation_type=operation_type, stage="downloading",
                    target_version=peeked.version, target_archive_sha256=digest,
                    previous_version=None if existing is None else str(existing["version"]),
                    previous_archive_sha256=(
                        None if existing is None else str(existing["archive_sha256"])),
                    target_path=str(self._base_dir / "capabilities" / "_pending"
                                    / capability_id),
                    staging_path=str(staging_root / "payload"),
                    backup_path=str(staging_root / "backup"))
        self._crash("after_intent")

        # —— verifying（签名/摘要/三防扫描/清单结构）——
        self._update_operation(op_id, "verifying")
        report = self._guard.verify(archive, expected_sha256=expected_sha256,
                                    signature=signature,
                                    public_key=self._platform_public_key)
        if not report.ok or report.manifest is None:
            code = report.code or "CAPABILITY_ARCHIVE_INVALID"
            self._fail(op_id, code, report.message)
            raise InstallError(code, report.message)
        manifest = report.manifest
        if existing is not None and manifest.version == str(existing["version"]):
            msg = f"同版本不可覆盖（US-CLI-38）：{capability_id} {manifest.version}"
            self._fail(op_id, CAPABILITY_SAME_VERSION, msg)
            raise InstallError(CAPABILITY_SAME_VERSION, msg)
        self._crash("after_verify")

        # —— staging（tmp/ 解包＋逐文件清单落位）——
        self._update_operation(op_id, "staging")
        payload = staging_root / "payload"
        try:
            digests = self._guard.safe_extract(archive, payload)
        except GuardViolation as exc:
            shutil.rmtree(staging_root, ignore_errors=True)
            self._fail(op_id, exc.code, exc.message)
            raise InstallError(exc.code, exc.message) from exc
        real_target = self._target_dir(manifest.kind, capability_id)
        with open(payload / INSTALL_MANIFEST_FILENAME, "w", encoding="utf-8") as fh:
            json.dump({"capability_id": capability_id, "kind": manifest.kind,
                       "version": manifest.version, "origin": origin,
                       "archive_sha256": digest, "files": digests,
                       "installed_at": _utc_now()},
                      fh, ensure_ascii=False, indent=1)
        self._set_operation_paths(op_id, str(real_target))
        self._crash("after_stage")

        # —— installing（先落阶段再改磁盘：旧版→备份，新版→切换）——
        self._update_operation(op_id, "installing")
        backup = staging_root / "backup"
        real_target.parent.mkdir(parents=True, exist_ok=True)  # rename 需父目录在位
        had_old = real_target.exists()
        if had_old:
            os.rename(real_target, backup)
        self._crash("after_backup")
        try:
            os.rename(payload, real_target)
        except OSError as exc:
            if had_old and not real_target.exists():
                os.rename(backup, real_target)  # 失败回退旧版（§3.3.3）
            self._fail(op_id, CAPABILITY_INSTALL_SWITCH_FAILED, f"切换失败已回退：{exc}")
            raise InstallError(CAPABILITY_INSTALL_SWITCH_FAILED,
                               f"安装切换失败，已回退旧版：{exc}") from exc
        self._crash("after_switch")

        # —— committed（SQL 事务：安装行终态＋operation committed）——
        relative = real_target.relative_to(self._base_dir).as_posix()
        with contextlib.closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    "UPDATE business_capability_install SET kind=?, version=?, origin=?,"
                    " origin_ref=?, status='installed', directory=?, archive_sha256=?,"
                    " installed_at=? WHERE id=?",
                    (manifest.kind, manifest.version, origin, origin_ref, relative,
                     digest, _utc_now(), install_id))
                self._update_operation(op_id, "committed", conn=conn)
        shutil.rmtree(staging_root, ignore_errors=True)  # SQL 已提交，备份可回收
        self._crash("after_commit")
        return InstallResult(install_id, capability_id, manifest.kind, manifest.version,
                             origin, "installed", str(real_target), digest)

    # —— 内部设施 ——

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path)
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _staging_root(self, op_id: str) -> Path:
        return self.data_root / "tmp" / f"install-{op_id}"  # §1.3：tmp/＝staging

    def _target_dir(self, kind: str, capability_id: str) -> Path:
        if kind not in KIND_TO_DIR:
            raise ValueError(f"非法能力种类：{kind!r}")
        return self._base_dir / "capabilities" / KIND_TO_DIR[kind] / capability_id

    def _crash(self, point: str) -> None:
        hook = self._crash_hooks.get(point)
        if isinstance(hook, type) and issubclass(hook, BaseException):
            raise hook()  # 注入异常类＝直接抛出
        if hook is not None:
            hook()  # 注入可调用＝以抛出等价进程终止

    def _assert_no_active_operation(
        self, conn: sqlite3.Connection, capability_id: str
    ) -> None:
        row = conn.execute(
            "SELECT 1 FROM business_capability_install_operation"
            " WHERE scope=? AND capability_id=? AND stage NOT IN ('committed','failed')",
            (self.scope, capability_id)).fetchone()
        if row is not None:
            raise InstallError(
                CAPABILITY_OPERATION_IN_PROGRESS,
                f"能力存在未收敛的安装操作（须先对账恢复）：{capability_id}")

    def _load_active(
        self, conn: sqlite3.Connection, capability_id: str
    ) -> sqlite3.Row | None:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT * FROM business_capability_install"
            " WHERE scope=? AND capability_id=? AND status!='uninstalled'"
            " AND deleted_at IS NULL", (self.scope, capability_id)).fetchone()
        return None if row is None else cast(sqlite3.Row, row)

    def _insert_operation(
        self, conn: sqlite3.Connection, *, op_id: str, install_id: str,
        capability_id: str, operation_type: str, stage: str, target_version: str,
        target_archive_sha256: str, previous_version: str | None,
        previous_archive_sha256: str | None, target_path: str, staging_path: str,
        backup_path: str | None = None,
    ) -> None:
        now = _utc_now()
        conn.execute(
            "INSERT INTO business_capability_install_operation"
            " (id, install_id, scope, capability_id, operation_type, stage,"
            "  target_version, target_archive_sha256, previous_version,"
            "  previous_archive_sha256, target_path, staging_path, backup_path,"
            "  created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (op_id, install_id, self.scope, capability_id, operation_type, stage,
             target_version, target_archive_sha256, previous_version,
             previous_archive_sha256, target_path, staging_path, backup_path, now, now))

    def _update_operation(
        self, op_id: str, stage: str, error: str | None = None, finished: bool = False,
        conn: sqlite3.Connection | None = None,
    ) -> None:
        """阶段推进先落库再改磁盘（§3.3.1）；终态附 finished_at。

        conn 传入＝并入调用方事务（如 committed 块），缺省自开连接。
        """
        def _apply(target: sqlite3.Connection) -> None:
            target.execute(
                "UPDATE business_capability_install_operation SET stage=?, error=?,"
                " finished_at=?, updated_at=? WHERE id=?",
                (stage, error, _utc_now() if finished else None, _utc_now(), op_id))
        if conn is not None:
            _apply(conn)
            return
        with contextlib.closing(self._connect()) as own:
            with own:
                _apply(own)

    def _set_operation_paths(self, op_id: str, target_path: str) -> None:
        with contextlib.closing(self._connect()) as conn:
            with conn:
                conn.execute(
                    "UPDATE business_capability_install_operation SET target_path=?,"
                    " updated_at=? WHERE id=?", (target_path, _utc_now(), op_id))

    def _fail(self, op_id: str, code: str, message: str) -> None:
        """终态失败（仅元数据级证据；磁盘已回退/未变更时才可标终态，§3.3.3）。"""
        self._update_operation(op_id, "failed", f"{code}: {message}", finished=True)
