"""安装器核心判据（T-b01；US-CLI-36/38；§3.3.1/§3.3.3/§3.5/§3.18）。

- b01-1 合法制品全流水：阶段机走到底、固定目录落位、staging 回收、安装行 installed；
- b01-2 红验·制品含符号链接现状无校验——首红（§3.6 保留语义：制品是不可信输入）：
  拒且无可装配半成品、载荷清理、仅元数据级失败证据（operation failed＋error 码）；
- b01-3 zip 炸弹拒（总体积超限分支）；b01-4 深路径/路径逃逸拒；
- b01-5 摘要不符拒；b01-6 平台 Ed25519 签名验通过/篡改拒；
- b01-7 更新先装新版再切流量＋旧版备份直至 SQL 提交后回收；
- b01-8 同版本不可覆盖（US-CLI-38）；b01-9 校验失败的更新保持旧版可用；
- b01-10 崩溃注入（意图/备份移动/切换后）：重启新实例后磁盘与操作表证据一致，
  三态收敛断言（旧版可用/新版可用/非终态待恢复）由 T-b05 对账器复验；
- b01-11 同能力非终态操作互斥；b01-12 卸载先持久化 operation 再回收；
- b01-13 §3.18 端点：清单/安装/卸载/操作视图＋制品路径 cache/ 白名单。
"""

from __future__ import annotations

import base64
import json
import sqlite3
import zipfile
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.installer.core import (
    CAPABILITY_OPERATION_IN_PROGRESS,
    CAPABILITY_SAME_VERSION,
    InstallError,
)
from uwork_kernel.installer.guard import (
    CAPABILITY_ARCHIVE_BOMB,
    CAPABILITY_ARCHIVE_DEEP_PATH,
    CAPABILITY_DIGEST_MISMATCH,
    CAPABILITY_SIGNATURE_INVALID,
    CAPABILITY_SYMLINK_FOUND,
    GuardLimits,
    InstallerGuard,
    sha256_file,
)

CID = "ab3cdefghijk"  # 合法 12 字符短 ID（§2.3.1）

# H-2：marketplace 源强制验签的测试签名面（公钥随安装器注入＋制品签名）
_SIGNING = Ed25519PrivateKey.generate()
_PUB = _SIGNING.public_key().public_bytes_raw()


def _signed(archive: Path) -> bytes:
    """对制品 sha256 摘要签名（与云端 ArtifactSigner 同约定；marketplace 判据共用）。"""
    return _SIGNING.sign(bytes.fromhex(sha256_file(Path(archive))))


class Crash(Exception):
    """崩溃注入信号（§3.7 验收：各阶段前后注入；进程级等价）。"""


def _manifest(cid: str = CID, kind: str = "skill", version: str = "1.0.0") -> bytes:
    return json.dumps(
        {
            "capability_id": cid,
            "kind": kind,
            "version": version,
            "display_name": "演示能力",
        }
    ).encode()


def _write_archive(
    path: Path,
    files: dict[str, bytes] | None = None,
    symlink: str | None = None,
    entry_name: str | None = None,
) -> Path:
    """构造制品 zip；symlink/entry_name 用于恶意制品分支。"""
    files = {
        "capability.json": _manifest(),
        "SKILL.md": b"---\nname: demo\n---\n# demo\n",
        **(files or {}),
    }
    with zipfile.ZipFile(path, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
        if symlink is not None:
            info = zipfile.ZipInfo(symlink)
            info.create_system = 3  # unix
            info.external_attr = 0o120777 << 16  # S_IFLNK
            zf.writestr(info, "../../outside")
        if entry_name is not None:
            zf.writestr(entry_name, b"evil")
    return path


@pytest.fixture
def data_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    root = tmp_path / "data-root"
    root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(root))
    return root


def _op_rows(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(
            conn.execute(
                "SELECT * FROM business_capability_install_operation ORDER BY created_at"
            ).fetchall()
        )


def _install_rows(data_root: Path) -> list[sqlite3.Row]:
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.row_factory = sqlite3.Row
        return list(
            conn.execute("SELECT * FROM business_capability_install").fetchall()
        )


# —— b01-1 合法制品全流水 ——


def test_legal_archive_full_pipeline(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    archive = _write_archive(tmp_path / "demo.zip")
    installer = CapabilityInstaller(data_root, platform_public_key=_PUB)
    result = installer.install(archive, CID, "marketplace", signature=_signed(archive))

    target = data_root / "capabilities" / "skills" / CID
    assert (target / "SKILL.md").read_bytes().startswith(b"---")
    assert result.status == "installed"
    assert result.version == "1.0.0"
    assert Path(result.directory) == target
    rows = _install_rows(data_root)
    assert len(rows) == 1 and rows[0]["status"] == "installed"
    assert rows[0]["origin"] == "marketplace"
    assert rows[0]["archive_sha256"] == result.archive_sha256
    ops = _op_rows(data_root)
    assert [op["stage"] for op in ops] == ["committed"]
    # staging 回收（操作终态且无恢复引用，§1.4）
    assert not (data_root / "tmp").exists() or not any(
        (data_root / "tmp").iterdir()
    )
    # 逐文件复验清单随目录落位（§3.3.1：解包目录复验依据）
    assert (target / "uwork-install.json").is_file()


# —— b01-2 红验·符号链接制品（首红判据） ——


def test_symlink_archive_rejected_no_half_artifact(
    data_root: Path, tmp_path: Path
) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    archive = _write_archive(tmp_path / "evil.zip", symlink="evil-link")
    installer = CapabilityInstaller(data_root)
    with pytest.raises(InstallError) as ei:
        installer.install(archive, CID, "organization")
    assert ei.value.code == CAPABILITY_SYMLINK_FOUND

    # 无可装配半成品；载荷清理；仅元数据级失败证据
    assert not (data_root / "capabilities" / "skills" / CID).exists()
    tmp_dir = data_root / "tmp"
    assert not tmp_dir.exists() or not any(tmp_dir.iterdir())
    ops = _op_rows(data_root)
    assert len(ops) == 1 and ops[0]["stage"] == "failed"
    assert CAPABILITY_SYMLINK_FOUND in (ops[0]["error"] or "")


# —— b01-3 炸弹 ——


def test_zip_bomb_rejected(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    guard = InstallerGuard(GuardLimits(max_total_bytes=64))
    archive = _write_archive(
        tmp_path / "bomb.zip", files={"payload.bin": b"x" * 4096}
    )
    installer = CapabilityInstaller(data_root, guard=guard)
    with pytest.raises(InstallError) as ei:
        installer.install(archive, CID, "organization")
    assert ei.value.code == CAPABILITY_ARCHIVE_BOMB
    assert not (data_root / "capabilities" / "skills" / CID).exists()


# —— b01-4 深路径/逃逸 ——


def test_deep_path_rejected(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    archive = _write_archive(
        tmp_path / "deep.zip", entry_name="../../../../../../etc/evil"
    )
    installer = CapabilityInstaller(data_root)
    with pytest.raises(InstallError) as ei:
        installer.install(archive, CID, "organization")
    assert ei.value.code == CAPABILITY_ARCHIVE_DEEP_PATH
    assert not (tmp_path / "etc").exists() and not (tmp_path.parent / "etc").exists()


# —— b01-5 摘要不符 ——


def test_digest_mismatch_rejected(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    archive = _write_archive(tmp_path / "demo.zip")
    installer = CapabilityInstaller(data_root)
    with pytest.raises(InstallError) as ei:
        installer.install(
            archive, CID, "organization", expected_sha256="0" * 64
        )
    assert ei.value.code == CAPABILITY_DIGEST_MISMATCH


# —— b01-6 平台签名 ——


def test_platform_signature(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    signing = Ed25519PrivateKey.generate()
    archive = _write_archive(tmp_path / "demo.zip")
    signature = signing.sign(bytes.fromhex(sha256_file(archive)))
    installer = CapabilityInstaller(
        data_root, platform_public_key=signing.public_key().public_bytes_raw()
    )
    ok = installer.install(archive, CID, "marketplace", signature=signature)
    assert ok.status == "installed"

    # 篡改制品后同签名 → 拒
    tampered = _write_archive(tmp_path / "tampered.zip", files={"extra": b"1"})
    installer2 = CapabilityInstaller(
        data_root, platform_public_key=signing.public_key().public_bytes_raw()
    )
    with pytest.raises(InstallError) as ei:
        installer2.update(
            tampered, CID, "marketplace", signature=signature
        )
    assert ei.value.code == CAPABILITY_SIGNATURE_INVALID


# —— b01-7/8/9 更新语义 ——


def test_update_keeps_backup_until_commit(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root, platform_public_key=_PUB)
    installer.install(_write_archive(tmp_path / "v1.zip"), CID, "marketplace",
                      signature=_signed(tmp_path / "v1.zip"))
    target = data_root / "capabilities" / "skills" / CID

    v2 = _write_archive(
        tmp_path / "v2.zip", files={"capability.json": _manifest(version="2.0.0")})
    result = installer.update(v2, CID, "marketplace", signature=_signed(v2))
    assert result.version == "2.0.0"
    rows = _install_rows(data_root)
    assert len(rows) == 1 and rows[0]["version"] == "2.0.0"
    ops = _op_rows(data_root)
    assert ops[-1]["operation_type"] == "update"
    assert ops[-1]["stage"] == "committed"
    assert ops[-1]["previous_version"] == "1.0.0"
    # 备份在 SQL 提交后回收
    assert not any((data_root / "tmp").iterdir())
    assert (target / "capability.json").is_file()


def test_same_version_rejected(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root)
    installer.install(_write_archive(tmp_path / "v1.zip"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID
    before = (target / "SKILL.md").read_bytes()

    with pytest.raises(InstallError) as ei:
        installer.update(_write_archive(tmp_path / "v1b.zip"), CID, "organization")
    assert ei.value.code == CAPABILITY_SAME_VERSION
    # 磁盘不动、安装行不动
    assert (target / "SKILL.md").read_bytes() == before
    assert _install_rows(data_root)[0]["version"] == "1.0.0"
    assert _op_rows(data_root)[-1]["stage"] == "failed"


def test_failed_update_keeps_old_version(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root)
    installer.install(_write_archive(tmp_path / "v1.zip"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID

    # 新版制品含符号链接 → 校验失败 → 旧版仍完整可用（先装新版再切流量的失败分支）
    with pytest.raises(InstallError):
        installer.update(
            _write_archive(tmp_path / "v2-evil.zip", symlink="x"), CID, "organization"
        )
    assert (target / "SKILL.md").is_file()
    assert _install_rows(data_root)[0]["version"] == "1.0.0"
    assert _install_rows(data_root)[0]["status"] == "installed"


# —— b01-10 崩溃注入 ——


def test_crash_after_intent_leaves_recoverable_state(
    data_root: Path, tmp_path: Path
) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    def crash() -> None:
        raise Crash

    installer = CapabilityInstaller(data_root, crash_hooks={"after_intent": crash})
    archive = _write_archive(tmp_path / "demo.zip")
    with pytest.raises(Crash):
        installer.install(archive, CID, "marketplace")

    # 重启（新实例）：无半成品、无可用安装行、操作非终态留证据
    fresh = CapabilityInstaller(data_root)
    assert not (data_root / "capabilities" / "skills" / CID).exists()
    assert _install_rows(data_root)[0]["status"] == "uninstalled"
    ops = _op_rows(data_root)
    assert ops[-1]["stage"] == "downloading"
    # 非终态操作未收敛前，同能力互斥
    with pytest.raises(InstallError) as ei:
        fresh.install(archive, CID, "marketplace")
    assert ei.value.code == CAPABILITY_OPERATION_IN_PROGRESS


def test_crash_after_switch_target_has_new_version(
    data_root: Path, tmp_path: Path
) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root)
    installer.install(_write_archive(tmp_path / "v1.zip"), CID, "organization")

    def crash() -> None:
        raise Crash

    updater = CapabilityInstaller(data_root, crash_hooks={"after_switch": crash})
    with pytest.raises(Crash):
        updater.update(
            _write_archive(
                tmp_path / "v2.zip",
                files={"capability.json": _manifest(version="2.0.0")},
            ),
            CID,
            "organization",
        )
    # 新版已切换（rename 先于 SQL）：目标符合新版本内容，SQL 未提交
    target = data_root / "capabilities" / "skills" / CID
    assert (target / "uwork-install.json").is_file()
    assert _install_rows(data_root)[0]["version"] == "1.0.0"
    assert _op_rows(data_root)[-1]["stage"] == "installing"


# —— b01-11 互斥（显式行注入） ——


def test_operation_mutex(data_root: Path, tmp_path: Path) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root)
    installer.install(_write_archive(tmp_path / "v1.zip"), CID, "organization")
    # 直接落一条非终态操作模拟崩溃残留
    with sqlite3.connect(data_root / "install.db") as conn:
        conn.execute(
            "INSERT INTO business_capability_install_operation"
            " (id, install_id, scope, capability_id, operation_type, stage,"
            "  target_version, target_archive_sha256, target_path, staging_path,"
            "  created_at, updated_at)"
            " VALUES ('opxxxxxxxxxx', (SELECT id FROM business_capability_install"
            "   WHERE capability_id=?), 'device', ?, 'update', 'staging', '9.0.0',"
            "  ?, '/', '/', ?, ?)",
            (CID, CID, "0" * 64, "2026-01-01T00:00:00+00:00", "2026-01-01T00:00:00+00:00"),
        )
    with pytest.raises(InstallError) as ei:
        installer.update(
            _write_archive(
                tmp_path / "v2.zip",
                files={"capability.json": _manifest(version="2.0.0")},
            ),
            CID,
            "organization",
        )
    assert ei.value.code == CAPABILITY_OPERATION_IN_PROGRESS


# —— b01-12 卸载 ——


def test_uninstall_persists_operation_then_recycles(
    data_root: Path, tmp_path: Path
) -> None:
    from uwork_kernel.installer.core import CapabilityInstaller

    installer = CapabilityInstaller(data_root)
    installer.install(_write_archive(tmp_path / "demo.zip"), CID, "organization")
    target = data_root / "capabilities" / "skills" / CID

    installer.uninstall(CID)
    assert not target.exists()
    rows = _install_rows(data_root)
    assert rows[0]["status"] == "uninstalled"  # 保留历史（§3.9）
    ops = _op_rows(data_root)
    assert ops[-1]["operation_type"] == "uninstall"
    assert ops[-1]["stage"] == "committed"

    with pytest.raises(InstallError):
        installer.uninstall(CID)  # 已无活跃安装


# —— b01-13 §3.18 端点 ——


def test_installer_endpoints(data_root: Path, tmp_path: Path) -> None:
    cache = data_root / "cache" / "browser-downloads"
    cache.mkdir(parents=True)
    archive = _write_archive(cache / "demo.zip")
    app = FastAPI()
    app.include_router(build_installer_router(data_root, platform_public_key=_PUB))
    client = TestClient(app)

    listed = client.get("/v1/capabilities")
    assert listed.status_code == 200
    assert [c for c in listed.json()["capabilities"] if c["origin"] != "builtin"] == []

    resp = client.post(
        "/v1/capabilities/install",
        json={
            "capability_id": CID,
            "version": "1.0.0",
            "archive_path": str(archive),
            "origin": "marketplace",
            "signature": base64.b64encode(_signed(archive)).decode(),
        },
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["version"] == "1.0.0" and body["status"] == "installed"

    listed = client.get("/v1/capabilities")
    assert [c["capability_id"] for c in listed.json()["capabilities"]
            if c["origin"] != "builtin"] == [CID]

    ops = client.get("/v1/capabilities/operations")
    assert ops.status_code == 200
    assert ops.json()["operations"][0]["stage"] == "committed"

    # 制品路径白名单：cache/ 外拒（CAPABILITY_ARCHIVE_LOCATION_INVALID）
    outside = _write_archive(tmp_path / "outside.zip")
    bad = client.post(
        "/v1/capabilities/install",
        json={"capability_id": CID, "archive_path": str(outside)},
    )
    assert bad.status_code == 422
    assert bad.json()["detail"]["code"] == "CAPABILITY_ARCHIVE_LOCATION_INVALID"

    un = client.post(f"/v1/capabilities/{CID}/uninstall")
    assert un.status_code == 200
    assert [c for c in client.get("/v1/capabilities").json()["capabilities"]
            if c["origin"] != "builtin"] == []
