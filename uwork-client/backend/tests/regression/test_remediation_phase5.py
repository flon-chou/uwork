"""阶段 5 复审修复轮判据（audit-phase5-client-core-2026-11.md §4/§5）。

- H-1 KB 导入路径劫持：filename 净化统一两处落盘（b64 物化与 raw/）；非法
  （绝对路径/``..``/分隔符/控制字符/超长）即拒且零落盘；物化时点在云嵌入
  告知确认之后（未确认＝零物化）。
- H-2 marketplace 强制验签 fail-closed：origin=marketplace 缺签名/缺公钥即拒
  ``CAPABILITY_SIGNATURE_REQUIRED``；带签名通过；非市场源不受影响；公钥经
  env ``UWORK_PLATFORM_PUBLIC_KEY`` 装配注入（读取/解码失败视同未注入）；
  专家市场补装路径带 signature。
- M-5 账号域安装中断恢复：对账扩账号库（install.db＋platform.db 都清点），
  账号域崩溃滞留 in_progress 的操作可收敛、后续安装不再被互斥卡死。
- M-6 L1 系统目录黑名单双形态：/tmp、/var（macOS resolve 形态 /private/tmp、
  /private/var）绑定拒绝。
- M-7 迁移导入不跟随符号链接：源内 symlink 文件/目录拒收记明细，目标内容
  不入制品，整体导入不中断。
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import sqlite3
import tempfile
import zipfile
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import FastAPI
from fastapi.testclient import TestClient

from uwork_kernel.api.installer import build_installer_router
from uwork_kernel.assembly.cli import load_platform_public_key
from uwork_kernel.expert.sync import ExpertSync
from uwork_kernel.installer.core import (
    CapabilityInstaller,
    InstallError,
)
from uwork_kernel.installer.guard import (
    CAPABILITY_SIGNATURE_REQUIRED,
    InstallerGuard,
    sha256_file,
)
from uwork_kernel.installer.recover import reconcile
from uwork_kernel.knowledge.importer import materialize_b64, sanitize_filename
from uwork_kernel.space.folders import SpaceFolderManager

CID = "ab3cdefghijk"
ACCOUNT = "qz4m2xk7ab3c"
_H2_SIGNING = Ed25519PrivateKey.generate()  # H-2 测试签名面（端点流用）


def _manifest(cid: str = CID, kind: str = "skill", version: str = "1.0.0") -> bytes:
    return json.dumps({"capability_id": cid, "kind": kind, "version": version,
                       "display_name": "演示"}).encode()


def _archive(path: Path, cid: str = CID, version: str = "1.0.0",
             body: bytes = b"demo") -> Path:
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("capability.json", _manifest(cid, version=version))
        zf.writestr("SKILL.md", body)
    return path


def _b64_archive_bytes(cid: str) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as zf:
        zf.writestr("capability.json", _manifest(cid))
        zf.writestr("SKILL.md", b"demo")
    return buffer.getvalue()


def _temp_staged() -> set[Path]:
    """当前 b64 物化临时目录快照（零落盘断言用）。"""
    return set(Path(tempfile.gettempdir()).glob("uwork-kb-import-*"))


def _expert_detail(bind_cid: str):  # type: ignore[no-untyped-def]
    """云端 detail 替身（绑定单技能；人设仅内存语义与本测试无关）。"""
    def detail(expert_id: str, etag: str | None) -> tuple[int, dict, str]:
        return 200, {
            "expert_id": expert_id, "name": "专家", "summary": "",
            "definition_version": 1, "definition_hash": "h" * 64,
            "bindings": [{"kind": "skill", "capability_id": bind_cid,
                          "compat_range": ">=1.0"}],
            "permissions": {}, "authorization_requirements": [],
        }, 'W/"v1-1"'

    return detail


# —— H-1：导入文件名净化（非法即拒且零落盘） ——


def test_h1_sanitize_filename_rejects_traversal_and_paths() -> None:
    for evil in ("/etc/passwd", "/etc/evil.txt", "../../evil", "a/../..",
                 "..", "", ".", "a\\b", "a\x00b", "名" * 128):
        with pytest.raises(ValueError, match="非法导入文件名"):
            sanitize_filename(evil)
    assert sanitize_filename("正常文件.md") == "正常文件.md"


def test_h1_materialize_b64_evil_names_zero_disk() -> None:
    payload = base64.b64encode(b"evil-content").decode()
    before = _temp_staged()
    for evil in ("/etc/uwork-evil", "../uwork-evil", "../../tmp/uwork-evil"):
        with pytest.raises(ValueError, match="非法导入文件名"):
            materialize_b64([(evil, payload)])
    assert not Path("/etc/uwork-evil").exists()  # 绝对/穿越目标未落盘
    assert _temp_staged() == before  # 非法项零临时目录产生（零落盘）


def test_h1_materialize_b64_sanitized_landing() -> None:
    content = "内容".encode()
    staged = materialize_b64([("ok.md", base64.b64encode(content).decode())])
    assert staged[0].filename == "ok.md"
    assert staged[0].path.parent.name.startswith("uwork-kb-import-")
    assert staged[0].path.read_bytes() == content


async def test_h1_import_requires_disclosure_before_materialize(
    tmp_path: Path,
) -> None:
    """未确认告知＝b64 零物化（H-1：物化时点后移至确认之后）。"""
    import httpx

    from tests.support.knowledge_fake_cloud import FakeCloud
    from tests.support.knowledge_stack import official_kb_stack
    from uwork_kernel.api.kb import build_kb_router
    from uwork_kernel.knowledge.service import KB_DISCLOSURE_REQUIRED

    cloud = FakeCloud().start()
    try:
        async with official_kb_stack(tmp_path, cloud) as stack:
            meta = await stack.service.create_kb("H-1 库")
            app = FastAPI()
            app.include_router(build_kb_router(stack.service))
            before = _temp_staged()
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://kernel",
                trust_env=False,
            ) as client:
                denied = await client.post(
                    f"/v1/kb/{meta.kb_id}/import",
                    json={"files": [{"filename": "/tmp/evil.md",
                                     "content_b64": base64.b64encode(b"x").decode()}],
                          "confirmed_disclosure": False},
                )
                assert denied.status_code == 400
                assert denied.json()["detail"]["code"] == KB_DISCLOSURE_REQUIRED
                assert _temp_staged() == before  # 未确认＝零物化

                rejected = await client.post(
                    f"/v1/kb/{meta.kb_id}/import",
                    json={"files": [{"filename": "/etc/evil.md",
                                     "content_b64": base64.b64encode(b"x").decode()}],
                          "confirmed_disclosure": True},
                )
                assert rejected.status_code == 422  # 非法文件名拒（确认之后仍拒）
                assert not Path("/etc/evil.md").exists()
                assert _temp_staged() == before
    finally:
        cloud.stop()


async def test_h1_stage_rejects_evil_filename_into_raw(tmp_path: Path) -> None:
    """raw/ 落盘点共用净化：恶意 filename 在 stage 即拒，raw/ 零写入。"""
    from tests.support.knowledge_fake_cloud import FakeCloud
    from tests.support.knowledge_stack import official_kb_stack
    from uwork_kernel.knowledge.importer import ImportFile

    cloud = FakeCloud().start()
    try:
        async with official_kb_stack(tmp_path, cloud) as stack:
            meta = await stack.service.create_kb("H-1 库")
            source = tmp_path / "src.md"
            source.write_text("x", encoding="utf-8")
            raw_dir = stack.account_dir / "knowledge_bases" / meta.kb_id / "raw"
            before = set(raw_dir.iterdir())
            with pytest.raises(ValueError, match="非法导入文件名"):
                await stack.service.import_docs(
                    meta.kb_id,
                    [ImportFile(path=source, filename="../escape.md")],
                    confirmed_disclosure=True,
                )
            assert set(raw_dir.iterdir()) == before  # raw/ 零落盘
    finally:
        cloud.stop()


# —— H-2：marketplace 强制验签 fail-closed ——


def test_h2_marketplace_missing_signature_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    signing = Ed25519PrivateKey.generate()
    archive = _archive(tmp_path / "demo.zip")
    installer = CapabilityInstaller(
        data_root, platform_public_key=signing.public_key().public_bytes_raw())
    with pytest.raises(InstallError) as ei:
        installer.install(archive, CID, "marketplace")  # 缺签名
    assert ei.value.code == CAPABILITY_SIGNATURE_REQUIRED
    assert not (data_root / "capabilities" / "skills" / CID).exists()
    with sqlite3.connect(data_root / "install.db") as conn:
        error = str(conn.execute(
            "SELECT error FROM business_capability_install_operation"
        ).fetchone()[0])
    assert CAPABILITY_SIGNATURE_REQUIRED in error  # 失败证据仅元数据级


def test_h2_marketplace_missing_public_key_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    signing = Ed25519PrivateKey.generate()
    archive = _archive(tmp_path / "demo.zip")
    installer = CapabilityInstaller(data_root)  # 公钥未注入
    with pytest.raises(InstallError) as ei:
        installer.install(archive, CID, "marketplace",
                          signature=signing.sign(bytes.fromhex(sha256_file(archive))))
    assert ei.value.code == CAPABILITY_SIGNATURE_REQUIRED
    assert not (data_root / "capabilities" / "skills" / CID).exists()


def test_h2_marketplace_signed_passes_and_non_marketplace_unaffected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    signing = Ed25519PrivateKey.generate()
    signed_archive = _archive(tmp_path / "signed.zip")
    installer = CapabilityInstaller(
        data_root, platform_public_key=signing.public_key().public_bytes_raw())
    ok = installer.install(signed_archive, CID, "marketplace",
                           signature=signing.sign(bytes.fromhex(sha256_file(signed_archive))))
    assert ok.status == "installed"

    # 非市场源（custom/migration）不要求签名、未注入公钥也不受影响
    other = "skillbbbb333"
    bare = CapabilityInstaller(data_root)
    assert bare.install(_archive(tmp_path / "plain.zip", cid=other),
                        other, "custom").status == "installed"
    migrated = "skillcccc444"
    assert bare.install(_archive(tmp_path / "mig.zip", cid=migrated),
                        migrated, "migration").status == "installed"


def test_h2_guard_require_signature_gate(tmp_path: Path) -> None:
    archive = _archive(tmp_path / "demo.zip")
    guard = InstallerGuard()
    report = guard.verify(archive, require_signature=True)  # 签名/公钥双缺
    assert not report.ok and report.code == CAPABILITY_SIGNATURE_REQUIRED
    signing = Ed25519PrivateKey.generate()
    report = guard.verify(archive, require_signature=True,
                          signature=signing.sign(archive.read_bytes()))
    assert report.code == CAPABILITY_SIGNATURE_REQUIRED  # 有签缺公钥同拒
    assert guard.verify(archive, require_signature=True, signature=b"x",
                        public_key=b"y" * 32).code != CAPABILITY_SIGNATURE_REQUIRED


def test_h2_public_key_env_injection(monkeypatch: pytest.MonkeyPatch) -> None:
    signing = Ed25519PrivateKey.generate()
    monkeypatch.setenv("UWORK_PLATFORM_PUBLIC_KEY", base64.b64encode(
        signing.public_key().public_bytes_raw()).decode())
    assert load_platform_public_key() == signing.public_key().public_bytes_raw()
    for bad in ("not-base64!!", base64.b64encode(b"short").decode()):
        monkeypatch.setenv("UWORK_PLATFORM_PUBLIC_KEY", bad)
        assert load_platform_public_key() is None  # 失败视同未注入
    monkeypatch.delenv("UWORK_PLATFORM_PUBLIC_KEY")
    assert load_platform_public_key() is None


def test_h2_install_endpoint_signature_flow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    cache = data_root / "cache" / "browser-downloads"
    cache.mkdir(parents=True)
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    archive = _archive(cache / "demo.zip")
    app = FastAPI()
    app.include_router(build_installer_router(
        data_root, platform_public_key=_H2_SIGNING.public_key().public_bytes_raw()))
    client = TestClient(app)

    missing = client.post("/v1/capabilities/install", json={
        "capability_id": CID, "archive_path": str(archive)})  # 缺签即拒
    assert missing.status_code == 422
    assert missing.json()["detail"]["code"] == CAPABILITY_SIGNATURE_REQUIRED

    ok = client.post("/v1/capabilities/install", json={
        "capability_id": CID, "archive_path": str(archive),
        "origin": "marketplace",
        "signature": base64.b64encode(
            _H2_SIGNING.sign(bytes.fromhex(sha256_file(archive)))).decode()})
    assert ok.status_code == 200, ok.text
    assert ok.json()["status"] == "installed"


def test_h2_expert_backfill_carries_signature(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """市场补装路径带 signature：有签装成；无签名通道 fail-closed 拒装不炸。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)
    signing = Ed25519PrivateKey.generate()
    key = signing.public_key().public_bytes_raw()
    data = _b64_archive_bytes(CID)
    sync = ExpertSync(
        account_dir, data_root=data_root, platform_public_key=key,
        cloud_detail=_expert_detail(CID),
        cloud_archive=lambda _binding: (data, signing.sign(
            bytes.fromhex(hashlib.sha256(data).hexdigest()))))
    report = sync.install("expertaaaa222")
    assert report.backfilled == [CID]
    assert (data_root / "capabilities" / "skills" / CID / "SKILL.md").is_file()

    # 缺签名通道（返回 None）→ fail-closed 拒装，绑定照记可重试（§4.4）
    other = "skilleeee444"
    other_data = _b64_archive_bytes(other)
    sync2 = ExpertSync(
        account_dir, data_root=data_root, platform_public_key=key,
        cloud_detail=_expert_detail(other),
        cloud_archive=lambda _binding: (other_data, None))
    report2 = sync2.install("expertbbbb3331")
    assert report2.backfilled == []
    assert not (data_root / "capabilities" / "skills" / other).exists()


# —— M-5：账号域安装中断恢复（对账扩账号库） ——


def test_m5_account_scope_interrupt_recovered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)

    class Crash(Exception):
        pass

    installer = CapabilityInstaller(data_root, scope="account",
                                    account_dir=account_dir,
                                    crash_hooks={"after_stage": Crash})
    with pytest.raises(Crash):
        installer.install(_archive(tmp_path / "a.zip"), CID, "custom")
    platform_db = account_dir / "platform.db"

    def _op_stage() -> str:
        with sqlite3.connect(platform_db) as conn:
            return str(conn.execute(
                "SELECT stage FROM business_capability_install_operation"
            ).fetchone()[0])

    assert _op_stage() == "staging"  # 崩溃残留（非终态）

    reconcile(data_root)  # 负例：未带账号目录＝只对账设备库，账号操作不收敛
    assert _op_stage() == "staging"

    report = reconcile(data_root, account_dir)  # M-5：两库都清点
    assert _op_stage() == "failed"  # 分支①：可重试 failed
    assert any(a.action == "retryable_interrupt" for a in report.actions)
    # 互斥解除：后续安装不再永久滞留 CAPABILITY_OPERATION_IN_PROGRESS
    fresh = CapabilityInstaller(data_root, scope="account", account_dir=account_dir)
    result = fresh.install(_archive(tmp_path / "a2.zip"), CID, "custom")
    assert result.status == "installed"
    assert (account_dir / "capabilities" / "skills" / CID / "SKILL.md").is_file()


def test_m5_account_replay_commit_uses_account_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """账号域分支②：目标符合新摘要 → 重放 SQL 提交（directory 按账号根相对）。"""
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)

    class Crash(Exception):
        pass

    installer = CapabilityInstaller(data_root, scope="account", account_dir=account_dir)
    installer.install(_archive(tmp_path / "v1.zip"), CID, "custom")
    updater = CapabilityInstaller(data_root, scope="account", account_dir=account_dir,
                                  crash_hooks={"after_switch": Crash})
    with pytest.raises(Crash):
        updater.update(_archive(tmp_path / "v2.zip", version="2.0.0",
                                body=b"new-body"), CID, "custom")
    reconcile(data_root, account_dir)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT version, status, directory FROM business_capability_install"
            " WHERE capability_id=? AND status!='uninstalled'", (CID,)).fetchone()
    assert row["version"] == "2.0.0" and row["status"] == "installed"
    target = account_dir / Path(str(row["directory"]))
    assert (target / "SKILL.md").read_bytes() == b"new-body"
    # 设备库不被账号操作污染（两库各清各的）
    with sqlite3.connect(data_root / "install.db") as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM business_capability_install_operation"
        ).fetchone()[0] == 0


# —— M-6：系统目录黑名单双形态 ——


def test_m6_system_dir_binding_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from uwork_kernel.space.crud import SPACE_FOLDER_OUT_OF_SCOPE, SpaceError

    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    account_dir = data_root / "accounts" / ACCOUNT
    from uwork_kernel.platform.db import init_databases

    init_databases(account_dir)
    manager = SpaceFolderManager(account_dir)
    space = manager.create_space("M-6 空间")
    for evil in ("/tmp", "/var", "/private/tmp", "/private/var"):
        with pytest.raises(SpaceError) as ei:
            manager.bind_folder(space.id, evil, device_id="m6dev00001")
        assert ei.value.code == SPACE_FOLDER_OUT_OF_SCOPE  # 双形态均命中


# —— M-7：迁移导入不跟随符号链接 ——


def test_m7_symlink_sources_rejected_from_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data_root = tmp_path / "data-root"
    data_root.mkdir()
    monkeypatch.setenv("UWORK_DATA_ROOT", str(data_root))
    legacy = tmp_path / "dot-workdeck"
    skill_dir = legacy / "skills" / "gongwen"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text(
        "---\nname: 公文\ndescription: 旧版\n---\n# 公文\n", encoding="utf-8")
    secret = tmp_path / "secret.txt"
    secret.write_text("SENTINEL-SSHKEY-m7", encoding="utf-8")
    (skill_dir / "leak").symlink_to(secret)  # 链接文件
    target_dir = tmp_path / "target-dir"
    target_dir.mkdir()
    (target_dir / "inner.txt").write_text("inner", encoding="utf-8")
    (skill_dir / "leakdir").symlink_to(target_dir)  # 链接目录

    from uwork_kernel.capability.legacy_import import MigrationImport, scan_legacy

    migrator = MigrationImport(data_root, legacy_root=legacy)
    scan = scan_legacy(legacy)
    item = next(i for i in scan.items if i.legacy_path == "skills/gongwen")
    report = migrator.import_items([item.id])
    assert len(report.imported) == 1  # 整体导入不中断
    assert sorted(report.skipped_symlinks) == [  # 拒收明细（M-7）
        "skills/gongwen/leak", "skills/gongwen/leakdir"]
    entry = report.imported[0]
    installed = data_root / "capabilities" / "skills" / entry.capability_id
    assert (installed / "SKILL.md").is_file()
    # 链接目标内容不入包：制品内无 leak/leakdir 条目、零 secret/inner 内容
    archive = (data_root / "cache" / "custom-staging"
               / f"migration-{entry.capability_id}.zip")
    with zipfile.ZipFile(archive) as zf:
        names = zf.namelist()
        assert "leak" not in names and "leakdir" not in names
        assert not any("inner.txt" in n for n in names)
        sentinel = b"SENTINEL-SSHKEY-m7"
        assert all(sentinel not in zf.read(n)
                   for n in names if n != "capability.json")
