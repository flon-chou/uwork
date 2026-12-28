"""制品安全门（T-b01；US-CLI-36；§3.3.1 verifying 三防、§3.6、§3.17 复用码）。

单点封装「扫描→校验→安全解包」：
- sha256 摘要（与市场元数据预期比对，``CAPABILITY_DIGEST_MISMATCH``）；
- 平台 Ed25519 签名验证（市场/组织分发制品；公钥由装配注入；H-2 裁定：
  marketplace 源签名/公钥任一缺失即拒 ``CAPABILITY_SIGNATURE_REQUIRED``
  fail-closed 不降级放行；非市场源未配置时如实上报 ``signature_verified=False``）；
- 解包三防（§3.3.1 staging）：zip 深路径/绝对路径/路径逃逸
  （``CAPABILITY_ARCHIVE_DEEP_PATH``）、炸弹＝总体积/单文件/压缩比/条目数
  超限（``CAPABILITY_ARCHIVE_BOMB``）、制品内符号链接必拒
  （``CAPABILITY_SYMLINK_FOUND``，§3.6「制品是不可信输入」原语义保留）；
- 清单解析与结构校验（``capability.json``；kind 对应入口文件在制品内存在）。

``safe_extract`` 与 ``verify`` 共用同一扫描器（纵深防御：解包路径逐条重验），
解包产出逐文件 sha256（§3.3.1：解包目录复验依据，不以压缩包摘要比目录字节）。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

# —— 错误码（复用 §3.17；新增码登记见 §3.3.1 错误码段） ——
CAPABILITY_SYMLINK_FOUND = "CAPABILITY_SYMLINK_FOUND"
CAPABILITY_MANIFEST_MISSING = "CAPABILITY_MANIFEST_MISSING"
CAPABILITY_MANIFEST_INVALID = "CAPABILITY_MANIFEST_INVALID"
CAPABILITY_ARCHIVE_INVALID = "CAPABILITY_ARCHIVE_INVALID"
CAPABILITY_ARCHIVE_DEEP_PATH = "CAPABILITY_ARCHIVE_DEEP_PATH"
CAPABILITY_ARCHIVE_BOMB = "CAPABILITY_ARCHIVE_BOMB"
CAPABILITY_DIGEST_MISMATCH = "CAPABILITY_DIGEST_MISMATCH"
CAPABILITY_SIGNATURE_INVALID = "CAPABILITY_SIGNATURE_INVALID"
CAPABILITY_SIGNATURE_REQUIRED = "CAPABILITY_SIGNATURE_REQUIRED"  # H-2 新码（§3.3.1）

MANIFEST_FILENAME = "capability.json"
KIND_ENTRY_FILES: dict[str, str] = {
    "skill": "SKILL.md",
    "connector": "connector.json",
    "plugin": "plugin.json",
}
_SHORT_ID_RE = re.compile(r"^[a-z2-7]{12}$")
_VERSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$")
_RANGE_TOKEN_RE = re.compile(r"^(>=|<=|>|<|=)?\s*(\d+(?:\.\d+){0,3})$")


class GuardViolation(Exception):
    """三防/清单校验拒绝（code 为 §3.3.1/§3.17 登记错误码）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class GuardLimits:
    """三防阈值（产品默认口径；测试可缩限构造触发分支）。"""

    max_total_bytes: int = 512 * 1024 * 1024
    max_file_bytes: int = 256 * 1024 * 1024
    max_ratio: int = 200
    max_entries: int = 20_000
    max_depth: int = 16
    max_name_bytes: int = 255


@dataclass(frozen=True)
class CapabilityManifest:
    """capability.json 清单视图（§3.3.1 verifying 结构校验产物）。"""

    capability_id: str
    kind: str
    version: str
    display_name: str


@dataclass(frozen=True)
class GuardReport:
    """verify 结论（失败仅元数据级证据：code＋message，不留载荷）。"""

    ok: bool
    code: str | None
    message: str
    archive_sha256: str
    signature_verified: bool
    manifest: CapabilityManifest | None
    entries: tuple[str, ...]


def sha256_file(path: Path) -> str:
    """流式摘要（制品可为大文件，不整体读入）。"""
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _check_entry_name(name: str, limits: GuardLimits) -> None:
    """深路径/绝对路径/逃逸/超长名单（zip slip 面全拒）。"""
    if not name or name.startswith("/") or "\\" in name or ":" in name:
        raise GuardViolation(
            CAPABILITY_ARCHIVE_DEEP_PATH, f"制品条目路径非法（绝对/盘符/反斜杠）：{name!r}"
        )
    parts = PurePosixPath(name).parts
    if any(part == ".." for part in parts):
        raise GuardViolation(CAPABILITY_ARCHIVE_DEEP_PATH, f"制品条目路径逃逸：{name!r}")
    if len(parts) > limits.max_depth:
        raise GuardViolation(
            CAPABILITY_ARCHIVE_DEEP_PATH, f"制品条目层级超限（>{limits.max_depth}）：{name!r}"
        )
    if len(name.encode("utf-8")) > limits.max_name_bytes:
        raise GuardViolation(CAPABILITY_ARCHIVE_DEEP_PATH, f"制品条目名超长：{name!r}")


def _version_tuple(version: str) -> tuple[int, ...]:
    return tuple(int(p) for p in version.strip().split("."))


def satisfies_range(version: str, compat_range: str) -> bool:
    """semver 区间判定（§3.8：高版本不假设向后兼容，须严格满足区间）。"""
    if not _VERSION_RE.match(version):
        raise ValueError(f"非法版本号：{version!r}")
    current = _version_tuple(version)
    for raw in re.split(r"[,\s]+", compat_range.strip()):
        if not raw:
            continue
        match = _RANGE_TOKEN_RE.match(raw)
        if match is None:
            raise ValueError(f"非法兼容区间：{compat_range!r}")
        op, bound = match.group(1) or "=", match.group(2)
        target = _version_tuple(bound)
        if op == ">=" and not current >= target:
            return False
        if op == ">" and not current > target:
            return False
        if op == "<=" and not current <= target:
            return False
        if op == "<" and not current < target:
            return False
        if op == "=" and current != target:
            return False
    return True


class InstallerGuard:
    """制品校验器（§3.3.1 verifying；无状态，可复用）。"""

    def __init__(self, limits: GuardLimits | None = None) -> None:
        self.limits = limits if limits is not None else GuardLimits()

    @staticmethod
    def valid_declared_name(value: object) -> bool:
        """入口清单可选声明名（V38；与云端 ArtifactScanner 同锚）：缺失/null 合法，
        存在须非空字符串且 ≤128。"""
        if value is None:
            return True
        return isinstance(value, str) and bool(value.strip()) and len(value.strip()) <= 128

    def verify(
        self,
        archive: Path,
        *,
        expected_sha256: str | None = None,
        signature: bytes | None = None,
        public_key: bytes | None = None,
        require_signature: bool = False,
    ) -> GuardReport:
        """sha256＋签名＋三防扫描＋清单结构校验（不解包）。

        H-2 fail-closed：``require_signature``（origin=marketplace 装配传入）时
        签名/公钥任一缺失即拒 ``CAPABILITY_SIGNATURE_REQUIRED``，不降级放行。
        """

        def _report(
            ok: bool,
            code: str | None,
            message: str,
            digest: str,
            signature_verified: bool,
            manifest: CapabilityManifest | None = None,
            entries: tuple[str, ...] = (),
        ) -> GuardReport:
            return GuardReport(ok, code, message, digest, signature_verified, manifest, entries)
        if not archive.is_file():
            return _report(
                False, CAPABILITY_ARCHIVE_INVALID, f"制品文件不存在：{archive}", "", False
            )
        if require_signature and (signature is None or public_key is None):
            missing = "制品签名" if signature is None else "平台公钥"
            return _report(
                False, CAPABILITY_SIGNATURE_REQUIRED,
                f"市场制品强制验签（fail-closed）：缺{missing}", "", False,
            )
        digest = sha256_file(archive)
        if expected_sha256 is not None and digest != expected_sha256:
            return _report(
                False, CAPABILITY_DIGEST_MISMATCH, "制品摘要与预期元数据不符", digest, False
            )
        signature_verified = False
        if signature is not None and public_key is not None:
            try:
                # 签名覆盖面＝制品 sha256 摘要字节（hex→bytes，与云端 ArtifactSigner 同约定）
                Ed25519PublicKey.from_public_bytes(public_key).verify(
                    signature, bytes.fromhex(digest)
                )
            except (InvalidSignature, ValueError) as exc:
                return _report(
                    False, CAPABILITY_SIGNATURE_INVALID, f"签名验证失败：{exc}", digest, False
                )
            signature_verified = True
        try:
            with zipfile.ZipFile(archive) as zf:
                entries = self._scan(zf)
                manifest = self._read_manifest(zf, entries)
        except GuardViolation as exc:
            return _report(False, exc.code, exc.message, digest, signature_verified)
        except (zipfile.BadZipFile, OSError) as exc:
            return _report(
                False, CAPABILITY_ARCHIVE_INVALID, f"制品不可解包：{exc}",
                digest, signature_verified,
            )
        return _report(
            True, None, "校验通过", digest, signature_verified,
            manifest, entries,
        )

    def peek_manifest(self, archive: Path) -> CapabilityManifest:
        """轻量清单窥探（安装意图持久化前取 kind/version 占位）。

        只解析 capability.json 字段，不做三防扫描——扫描仍归 verifying；
        恶意制品在意图落库后于 verifying 拒绝（保留元数据级失败证据）。
        """
        with zipfile.ZipFile(archive) as zf:
            entries = tuple(zf.namelist())
            return self._read_manifest(zf, entries, require_entry_file=False)

    def safe_extract(self, archive: Path, dest: Path) -> dict[str, str]:
        """三防解包到空目录 dest，返回逐文件 sha256（键＝制品内相对 POSIX 路径）。"""
        dest.mkdir(parents=True, exist_ok=True)
        digests: dict[str, str] = {}
        with zipfile.ZipFile(archive) as zf:
            self._scan(zf)  # 解包前整档重验（纵深防御）
            for info in zf.infolist():
                _check_entry_name(info.filename, self.limits)
                target = dest.joinpath(*PurePosixPath(info.filename).parts)
                if info.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                with zf.open(info) as src, open(target, "wb") as out:
                    for chunk in iter(lambda: src.read(1 << 20), b""):
                        digest.update(chunk)
                        out.write(chunk)
                # 保留制品内的可执行位（插件 com.uwork/cli/bin 捆绑可执行依赖；
                # 不开组/其他写权限，仅归一为 0755）
                mode = info.external_attr >> 16
                if mode & 0o111:
                    os.chmod(target, 0o755)
                digests[info.filename] = digest.hexdigest()
        return digests

    # —— 内部设施 ——

    def _scan(self, zf: zipfile.ZipFile) -> tuple[str, ...]:
        """整档三防扫描（符号链接/炸弹/深路径；返回条目名清单）。"""
        infos = zf.infolist()
        if len(infos) > self.limits.max_entries:
            raise GuardViolation(
                CAPABILITY_ARCHIVE_BOMB,
                f"制品条目数超限（{len(infos)}>{self.limits.max_entries}）",
            )
        names: list[str] = []
        total = 0
        for info in infos:
            _check_entry_name(info.filename, self.limits)
            mode = info.external_attr >> 16
            if mode and stat.S_ISLNK(mode):
                raise GuardViolation(
                    CAPABILITY_SYMLINK_FOUND, f"制品含符号链接：{info.filename!r}"
                )
            names.append(info.filename)
            if info.is_dir():
                continue
            if info.file_size > self.limits.max_file_bytes:
                raise GuardViolation(
                    CAPABILITY_ARCHIVE_BOMB,
                    f"制品单文件超限：{info.filename!r}（{info.file_size} 字节）",
                )
            if info.compress_size > 0:
                ratio = info.file_size // info.compress_size
                if ratio > self.limits.max_ratio:
                    raise GuardViolation(
                        CAPABILITY_ARCHIVE_BOMB,
                        f"制品压缩比异常（{ratio}>{self.limits.max_ratio}）：{info.filename!r}",
                    )
            total += info.file_size
            if total > self.limits.max_total_bytes:
                raise GuardViolation(
                    CAPABILITY_ARCHIVE_BOMB, "制品解包总体积超限（炸弹判定）"
                )
        return tuple(names)

    def _read_manifest(
        self,
        zf: zipfile.ZipFile,
        entries: tuple[str, ...],
        *,
        require_entry_file: bool = True,
    ) -> CapabilityManifest:
        if MANIFEST_FILENAME not in entries:
            raise GuardViolation(
                CAPABILITY_MANIFEST_MISSING, f"制品缺清单：{MANIFEST_FILENAME}"
            )
        try:
            raw = json.loads(zf.read(MANIFEST_FILENAME).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise GuardViolation(
                CAPABILITY_MANIFEST_INVALID, f"清单不可解析：{exc}"
            ) from exc
        if not isinstance(raw, dict):
            raise GuardViolation(CAPABILITY_MANIFEST_INVALID, "清单须为对象")
        cid = raw.get("capability_id")
        kind = raw.get("kind")
        version = raw.get("version")
        display = raw.get("display_name")
        if not isinstance(cid, str) or not _SHORT_ID_RE.match(cid):
            raise GuardViolation(
                CAPABILITY_MANIFEST_INVALID, f"清单 capability_id 非法：{cid!r}"
            )
        if not isinstance(kind, str) or kind not in KIND_ENTRY_FILES:
            raise GuardViolation(CAPABILITY_MANIFEST_INVALID, f"清单 kind 非法：{kind!r}")
        if not isinstance(version, str) or not _VERSION_RE.match(version):
            raise GuardViolation(
                CAPABILITY_MANIFEST_INVALID, f"清单 version 非法：{version!r}"
            )
        if not isinstance(display, str) or not 1 <= len(display) <= 100:
            raise GuardViolation(
                CAPABILITY_MANIFEST_INVALID, f"清单 display_name 非法：{display!r}"
            )
        if require_entry_file and KIND_ENTRY_FILES[kind] not in entries:
            raise GuardViolation(
                CAPABILITY_MANIFEST_INVALID,
                f"{kind} 制品缺入口文件 {KIND_ENTRY_FILES[kind]!r}",
            )
        return CapabilityManifest(cid, kind, version, display)
