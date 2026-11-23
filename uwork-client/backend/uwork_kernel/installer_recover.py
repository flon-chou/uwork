"""安装中断恢复与幂等修复（T-b02/T-b05；§3.7；US-CLI-36）。

reconcile（启动/每次安装前触发）按 §3.7 七分支处置非终态操作：①未动磁盘→
failed 可重试＋回收 staging；②目标符合新摘要→重放 SQL 提交；③旧在位＋staging
符合新摘要→重放切换；④备份符合旧摘要→恢复旧版；⑤旧新均不可信→broken＋证据
保留；⑥无主目录→quarantine/（无 TTL，只准用户确认清理）；⑦已提交内容与清单
不符→broken＋告警。插件链接比对联动 check_link_invariants；卸载中断按重放
完成/还原收敛。M-5：账号域（platform.db）与设备域（install.db）两库都清点。
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import shutil
import sqlite3
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

CAPABILITY_LINK_UNREGISTERED = "CAPABILITY_LINK_UNREGISTERED"  # §3.6②
CAPABILITY_LINK_ESCAPE = "CAPABILITY_LINK_ESCAPE"        # §3.6①
CAPABILITY_LINK_IN_FIXED_DIR = "CAPABILITY_LINK_IN_FIXED_DIR"  # §3.6③
INSTALL_MANIFEST_FILENAME = "uwork-install.json"


@dataclass(frozen=True)
class InvariantViolation:
    code: str
    message: str
    plugin_id: str | None = None


@dataclass(frozen=True)
class RecoverAction:
    op_id: str | None
    capability_id: str
    action: str
    detail: str


@dataclass(frozen=True)
class RecoverReport:
    actions: tuple[RecoverAction, ...] = ()
    quarantined: tuple[Path, ...] = ()
    cleaned: tuple[Path, ...] = ()
    broken: tuple[str, ...] = ()
    link_violations: tuple[InvariantViolation, ...] = ()


def check_link_invariants(data_root: Path) -> list[InvariantViolation]:
    """§3.6 三条不变量启动自检（①越界②未登记/target 变更③固定目录禁链接）。

    只报告不改状态；置 broken 由对账器（T-b05 reconcile）按本清单处置。"""
    violations: list[InvariantViolation] = []
    for kind in ("skills", "connectors"):  # ③：固定目录内禁止任何链接
        fixed_root = data_root / "capabilities" / kind
        if not fixed_root.is_dir():
            continue
        for path in fixed_root.rglob("*"):
            if path.is_symlink():
                violations.append(InvariantViolation(
                    CAPABILITY_LINK_IN_FIXED_DIR,
                    f"固定目录内出现链接（Agent 读取路径纯净性违例）：{path}"))
    plugins_root = data_root / "capabilities" / "plugins"
    if not plugins_root.is_dir():
        return violations
    for plugin_dir in plugins_root.iterdir():
        if not plugin_dir.is_dir():
            continue
        registered = _registered_links(data_root, plugin_dir)
        links_dir = plugin_dir / "links"
        actual: set[str] = set()
        if links_dir.is_dir():
            for path in links_dir.iterdir():
                if path.name == "links.json":
                    continue
                actual.add(path.name)
                if path.is_symlink():
                    resolved = path.resolve()
                    if data_root.resolve() not in resolved.parents:
                        violations.append(InvariantViolation(
                            CAPABILITY_LINK_ESCAPE, f"插件链接 target 越出数据根："
                            f"{path} → {resolved}", plugin_dir.name))
                    entry = registered.get(path.name)
                    if entry is not None:
                        expected = (links_dir / entry["target"]).resolve()
                        if resolved != expected:  # ②：登记 target 已变更
                            violations.append(InvariantViolation(
                                CAPABILITY_LINK_UNREGISTERED, f"插件链接 target"
                                f" 已变更：{path} → {resolved}（登记：{expected}）",
                                plugin_dir.name))
        for name in sorted(actual - set(registered)):  # ②：未登记链接
            violations.append(InvariantViolation(
                CAPABILITY_LINK_UNREGISTERED, f"插件目录存在未登记链接：{name}",
                plugin_dir.name))
        for name, entry in registered.items():  # ①：登记 target 越界
            target = (links_dir / entry["target"]).resolve()
            if data_root.resolve() not in target.parents:
                violations.append(InvariantViolation(
                    CAPABILITY_LINK_ESCAPE,
                    f"登记链接 target 越出数据根：{name} → {target}", plugin_dir.name))
    return violations


def _registered_links(data_root: Path, plugin_dir: Path) -> dict[str, dict[str, str]]:
    """登记面＝安装行 links_json（§3.6②：安装器自建链接全部登记在安装记录）。"""
    db_path = data_root / "install.db"
    if not db_path.is_file():
        return {}
    try:
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            row = conn.execute(
                "SELECT links_json FROM business_capability_install WHERE"
                " capability_id=? AND status!='uninstalled'"
                " AND deleted_at IS NULL", (plugin_dir.name,)).fetchone()
    except sqlite3.Error:
        return {}
    try:
        raw = json.loads(str(row[0])) if row is not None and row[0] else []
    except json.JSONDecodeError:
        return {}
    if not isinstance(raw, list):
        return {}
    return {str(item.get("component_id")): {
                "type": str(item.get("type", "symlink")),
                "target": str(item.get("target", ""))}
            for item in raw
            if isinstance(item, dict) and item.get("component_id")}


def _dir_state(directory: Path, expected_sha: str | None = None) -> str | None:
    """目录可信性：读 uwork-install.json 逐文件摘要复验（§3.3.1）。

    返回 'trusted'/None；expected_sha 不匹配或清单缺失/不符 → None（不可信）。
    """
    manifest_path = directory / INSTALL_MANIFEST_FILENAME
    if not manifest_path.is_file():
        return None
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if expected_sha is not None and manifest.get("archive_sha256") != expected_sha:
        return None
    files = manifest.get("files")
    if not isinstance(files, dict):
        return None
    actual: set[str] = set()
    for path in directory.rglob("*"):
        if path.is_file() and path.name != INSTALL_MANIFEST_FILENAME:
            rel = path.relative_to(directory).as_posix()
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            if files.get(rel) != digest:  # 逐文件摘要复验（§3.3.1）
                return None
            actual.add(rel)
    if actual != set(files):
        return None
    return "trusted"


def _prune(path: Path, data_root: Path) -> None:
    """回收目录（仅数据根 tmp/ 内；库内路径可能损坏/伪造，越界不动）。"""
    try:
        resolved = path.resolve()
        tmp_root = (data_root / "tmp").resolve()
        if tmp_root != resolved and tmp_root not in resolved.parents:
            return
    except OSError:
        return
    if resolved.is_dir():
        shutil.rmtree(resolved, ignore_errors=True)
    elif resolved.exists():
        resolved.unlink(missing_ok=True)


def _finish_op(conn: sqlite3.Connection, op_id: str, stage: str, error: str) -> None:
    now = datetime.now(UTC).isoformat()
    conn.execute(
        "UPDATE business_capability_install_operation SET stage=?, error=?,"
        " finished_at=?, updated_at=? WHERE id=?", (stage, error, now, now, op_id))


def _commit_install_row(conn: sqlite3.Connection, op_id: str, directory: Path,
                         base_dir: Path) -> None:
    """分支②/③的 SQL 重放：安装行终态＋operation committed（M-5 基目录参数化）。"""
    op = conn.execute(
        "SELECT install_id, capability_id, target_version, target_archive_sha256"
        " FROM business_capability_install_operation WHERE id=?",
        (op_id,)).fetchone()
    relative = directory.relative_to(base_dir).as_posix()
    conn.execute(
        "UPDATE business_capability_install SET status='installed', version=?,"
        " directory=?, archive_sha256=? WHERE id=?",
        (str(op[2]), relative, str(op[3]), str(op[0])))
    _finish_op(conn, op_id, "committed", "")


def reconcile(data_root: Path, account_dir: Path | None = None) -> RecoverReport:
    """启动/安装前对账（§3.7）：七分支处置＋孤儿隔离＋链接不变量联动。

    M-5：账号域安装状态落 platform.db——account_dir 提供即两库都清点
    （账号域崩溃滞留 in_progress 的操作按同协议收敛，不再永久滞留）。
    """
    actions: list[RecoverAction] = []
    broken: list[str] = []
    db_path = data_root / "install.db"
    if not db_path.is_file():  # 无库＝记录丢失（§1.4）——仍扫孤儿与链接
        found = _scan_orphans(data_root, set())
        return RecoverReport(tuple(found[0]), tuple(found[1]), tuple(found[2]),
                             tuple(found[3]), tuple(check_link_invariants(data_root)))
    referenced = _reconcile_ops(db_path, data_root, "device", data_root,
                                actions, broken)
    if account_dir is not None and (account_dir / "platform.db").is_file():
        # M-5：账号库同协议对账（staging 一律在数据根 tmp/，基目录换账号目录）
        referenced |= _reconcile_ops(account_dir / "platform.db", data_root,
                                     "account", account_dir, actions, broken)
    quarantined: list[Path] = []
    cleaned: list[Path] = []
    # ⑥ 无主目录 → quarantine（无 TTL 自动删除，只准用户确认清理）
    with contextlib.closing(sqlite3.connect(db_path)) as conn:
        for row in conn.execute(
            "SELECT directory FROM business_capability_install WHERE"
            " scope='device' AND deleted_at IS NULL").fetchall():
            referenced.add(str(data_root / str(row[0])))
    found = _scan_orphans(data_root, referenced)
    quarantined.extend(q for q in found[1])
    actions.extend(a for a in found[0])
    # 已终态且无操作表引用的 staging 才可清理（§1.4/§3.7 负例：非终态不清理）
    tmp_root = data_root / "tmp"
    if tmp_root.is_dir():
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            live = {str(r[0]) for r in conn.execute(
                "SELECT staging_path FROM business_capability_install_operation"
                " WHERE stage NOT IN ('committed','failed')").fetchall()}
        for entry in sorted(tmp_root.iterdir()):
            if str(entry) in live or any(s.startswith(str(entry)) for s in live):
                continue
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)
            cleaned.append(entry)
    violations = check_link_invariants(data_root)
    plugin_ids = {v.plugin_id for v in violations if v.plugin_id is not None}
    if plugin_ids:
        with contextlib.closing(sqlite3.connect(db_path)) as conn:
            with conn:
                for pid in sorted(plugin_ids):
                    conn.execute(
                        "UPDATE business_capability_install SET status='broken'"
                        " WHERE capability_id=? AND scope='device'"
                        " AND status='installed'", (pid,))
                    broken.append(pid)
                    actions.append(RecoverAction(
                        None, pid, "link_invariant_broken", "插件链接不变量违例"))
    return RecoverReport(tuple(actions), tuple(quarantined), tuple(cleaned),
                         tuple(broken), tuple(violations))


def _reconcile_ops(db_path: Path, data_root: Path, scope: str, base_dir: Path,
                   actions: list[RecoverAction], broken: list[str]) -> set[str]:
    """单库非终态操作七分支处置＋⑦内容复验（device=install.db／account=
    platform.db，M-5）；actions/broken 就地累积，返回活跃目标路径集。"""
    with contextlib.closing(sqlite3.connect(db_path)) as conn:
        conn.row_factory = sqlite3.Row
        ops = conn.execute(
            "SELECT * FROM business_capability_install_operation"
            " WHERE stage NOT IN ('committed','failed') ORDER BY created_at"
        ).fetchall()
        active_targets = {str(op["target_path"]) for op in ops}
        with conn:
            for op in ops:
                actions.extend(
                    _recover_operation(conn, data_root, scope, base_dir, op))
            # ⑦ 已提交安装内容与制品内容清单不符 → broken＋告警
            for row in conn.execute(
                "SELECT capability_id, directory, archive_sha256 FROM"
                " business_capability_install WHERE scope=?"
                " AND status='installed' AND deleted_at IS NULL", (scope,)
            ).fetchall():
                directory = base_dir / str(row["directory"])
                if directory.is_dir() and _dir_state(
                        directory, str(row["archive_sha256"])) is None:
                    conn.execute(
                        "UPDATE business_capability_install SET status='broken'"
                        " WHERE capability_id=? AND scope=?",
                        (str(row["capability_id"]), scope))
                    broken.append(str(row["capability_id"]))
                    actions.append(RecoverAction(
                        None, str(row["capability_id"]), "content_mismatch",
                        "已提交内容与制品内容清单不符（§3.7 分支⑦）"))
    return active_targets


def _scan_orphans(data_root: Path, referenced: set[str]
                  ) -> tuple[list[RecoverAction], list[Path], list[Path], list[str]]:
    """⑥ 无主目录扫描：移设备级 quarantine/；顺带清理无引用 tmp 残留。"""
    actions: list[RecoverAction] = []
    quarantined: list[Path] = []
    cleaned: list[Path] = []
    caps_root = data_root / "capabilities"
    if caps_root.is_dir():
        for kind in ("skills", "connectors", "plugins"):
            kind_root = caps_root / kind
            if not kind_root.is_dir():
                continue
            for entry in sorted(kind_root.iterdir()):
                if not entry.is_dir() or str(entry) in referenced:
                    continue
                dest = data_root / "quarantine" / f"{kind}-{entry.name}"
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(entry), str(dest))
                quarantined.append(dest)
                actions.append(RecoverAction(
                    None, entry.name, "quarantine",
                    f"无安装/操作记录归属，移入隔离区：{dest}"))
    return actions, quarantined, cleaned, []


def _recover_operation(conn: sqlite3.Connection, data_root: Path, scope: str,
                       base_dir: Path, op: sqlite3.Row) -> list[RecoverAction]:
    """单操作七分支处置（§3.7 前六分支；⑦在 _reconcile_ops；M-5 域参数化）。"""
    op_id, cid = str(op["id"]), str(op["capability_id"])
    stage, op_type = str(op["stage"]), str(op["operation_type"])
    target = Path(str(op["target_path"]))
    staging = Path(str(op["staging_path"]))
    backup = Path(str(op["backup_path"])) if op["backup_path"] else None
    actions: list[RecoverAction] = []

    def fail(reason: str) -> None:
        _finish_op(conn, op_id, "failed", reason)

    if op_type == "uninstall":
        if not target.exists():
            conn.execute(
                "UPDATE business_capability_install SET status='uninstalled'"
                " WHERE capability_id=? AND scope=?", (cid, scope))
            _finish_op(conn, op_id, "committed", "")
            actions.append(RecoverAction(op_id, cid, "replay_uninstall", "卸载重放完成"))
        else:
            if backup is not None and backup.is_dir():
                _prune(backup.parent, data_root)  # 目标在位：弃备份保现状
            fail("卸载中断：目标仍在位，按未卸载收敛（可重试）")
            actions.append(RecoverAction(op_id, cid, "uninstall_kept", "目标保留"))
        return actions

    if stage in ("downloading", "verifying", "staging"):  # ①未动磁盘→可重试
        _prune(staging.parent, data_root)
        fail("安装中断（阶段未改磁盘），可重试")
        actions.append(RecoverAction(op_id, cid, "retryable_interrupt",
                                     f"阶段 {stage} 中断，staging 已回收"))
        return actions

    new_ok = target.is_dir() and _dir_state(
        target, str(op["target_archive_sha256"])) is not None
    old_ok = target.is_dir() and op["previous_archive_sha256"] is not None \
        and _dir_state(target, str(op["previous_archive_sha256"])) is not None
    staging_ok = staging.is_dir() and _dir_state(
        staging, str(op["target_archive_sha256"])) is not None
    backup_ok = backup is not None and backup.is_dir() \
        and op["previous_archive_sha256"] is not None \
        and _dir_state(backup, str(op["previous_archive_sha256"])) is not None

    if new_ok:  # ②重放 SQL 提交（唯一操作键保证不重复安装）
        _commit_install_row(conn, op_id, target, base_dir)
        _prune(staging.parent, data_root)
        actions.append(RecoverAction(op_id, cid, "replay_commit", "目标符合新摘要"))
        return actions
    if old_ok and staging_ok:  # ③重放切换
        try:
            os.rename(target, staging.parent / "backup")
            os.rename(staging, target)
            _commit_install_row(conn, op_id, target, base_dir)
            _prune(staging.parent, data_root)
            actions.append(RecoverAction(op_id, cid, "replay_switch", "重放切换"))
        except OSError as exc:  # 失败还原旧版
            fail(f"重放切换失败，旧版保持：{exc}")
            actions.append(RecoverAction(op_id, cid, "switch_failed", str(exc)))
        return actions
    if not target.exists() and backup_ok and backup is not None:  # ④恢复旧版＋failed
        os.rename(backup, target)
        _prune(staging.parent, data_root)
        fail("目标缺失，已从备份恢复旧版（§3.7 分支④）")
        actions.append(RecoverAction(op_id, cid, "restore_old", "备份符合旧摘要"))
        return actions
    if old_ok:  # 目标=旧版在位且无可信新版 → 等价恢复完成
        _prune(staging.parent, data_root)
        fail("新版不可信，旧版保持可用（§3.7 分支④等价收敛）")
        actions.append(RecoverAction(op_id, cid, "restore_old", "旧版本就在位"))
        return actions
    # ⑤旧新均不可信 → broken＋证据保留
    conn.execute(
        "UPDATE business_capability_install SET status='broken'"
        " WHERE capability_id=? AND scope=?", (cid, scope))
    fail("旧新目标均不可信，标 broken 并保留证据（§3.7 分支⑤）")
    actions.append(RecoverAction(op_id, cid, "broken", "双侧摘要不符"))
    return actions
