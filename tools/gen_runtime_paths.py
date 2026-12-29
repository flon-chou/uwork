#!/usr/bin/env python3
"""runtime_paths 生成器（GUARDRAIL-05；真源=software-design/data-root.md §1.3）。

内含规范路径清单（结构化）；生成前解析 §1.3 目录树代码块做一致性比对
（树中路径 ⊆ 清单，归一占位符后比较），不一致退出非零——新增目录先改
设计正文再改本清单重新生成（§1.6 规则 4）。--check 模式不写盘，仅比对
生成物是否等于最新输出（供 make paths-check）。
"""

import argparse
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DESIGN_MD = REPO / "docs" / "design" / "software-design" / "data-root.md"
PY_OUT = REPO / "uwork-client" / "backend" / "uwork_kernel" / "platform" / "runtime_paths.py"
TS_OUT = REPO / "uwork-client" / "frontend" / "src" / "main" / "paths.ts"

_PLACEHOLDER = re.compile(r"<[^>]+>")
_TREE_LINE = re.compile(r"^([\s│]*)(?:├──|└──) (.+)$")

# 规范路径清单（占位符归一为 <*>；cache/browser-downloads/ 登记于 §1.3 注释文字（US-CLI-68），树形图未画）
SPEC = [
    "capabilities/",
    "capabilities/skills/<capability_id>/",
    "capabilities/connectors/<capability_id>/",
    "capabilities/plugins/<plugin_id>/",
    "plugin-data/",
    "plugin-data/<plugin_id>/",
    "managed-bin/",
    "accounts/<account_key>/",
    "accounts/<account_key>/engine.db",
    "accounts/<account_key>/platform.db",
    "accounts/<account_key>/session-read.json",
    "accounts/<account_key>/notification-state.json",
    "accounts/<account_key>/personal-preference.json",
    "accounts/<account_key>/hooks/hooks.json",
    "accounts/<account_key>/hook-data/",
    "accounts/<account_key>/capabilities/",
    "accounts/<account_key>/capabilities/skills/<capability_id>/",
    "accounts/<account_key>/capabilities/connectors/",
    "accounts/<account_key>/capabilities/plugins/",
    "accounts/<account_key>/skills/<capability_id>-<artifact_sha256_12>/",
    "accounts/<account_key>/agents/<agent_id>/",
    "accounts/<account_key>/spaces/<space_id>/",
    "accounts/<account_key>/memory/<space_id>/.reme/",
    "accounts/<account_key>/memory/default/.reme/",
    "accounts/<account_key>/knowledge_bases/",
    "accounts/<account_key>/knowledge_bases/<kb_id>/raw/",
    "accounts/<account_key>/knowledge_bases/<kb_id>/manifest.json",
    "accounts/<account_key>/knowledge_bases/index/",
    "quarantine/",
    "install.db",
    "device.json",
    "settings.device.json",
    "local-data-clear.json",
    "logs/",
    "crash/",
    "cache/",
    "cache/browser-downloads/",
    "cache/capability-downloads/",
    "cache/import-staging/",
    "cache/update-staging/",
    "tmp/",
]

PY_TEMPLATE = '''"""运行时数据根路径常量（生成物：tools/gen_runtime_paths.py；
真源=software-design/data-root.md §1.3）。

勿手改；新增目录先改设计正文与生成器清单再重新生成（§1.6 规则 4）。
数据根：env UWORK_DATA_ROOT 覆盖（开发与测试用）；无 env 缺省开发根
~/.uwork-dev（与生产完全隔离），生产形态由客户端主进程显式设 env。
"""

from __future__ import annotations

import os
import re
from pathlib import Path

ACCOUNT_KEY_PATTERN = r"^[a-z2-7]{12}$"

_CAPABILITY_ID_RE = re.compile(ACCOUNT_KEY_PATTERN)
_ACCOUNT_KEY_RE = _CAPABILITY_ID_RE
_CAPABILITY_KINDS: frozenset[str] = frozenset({"skills", "connectors", "plugins"})


def data_root() -> Path:
    env = os.environ.get("UWORK_DATA_ROOT")
    return Path(env) if env else Path.home() / ".uwork-dev"


def accounts_root() -> Path:
    return data_root() / "accounts"


def account_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return accounts_root() / account_id


def capabilities_dir(kind: str) -> Path:
    if kind not in _CAPABILITY_KINDS:
        raise ValueError(f"非法能力种类（须 skills/connectors/plugins）：{kind!r}")
    return data_root() / "capabilities" / kind


def account_skills_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "skills"


def plugin_data_dir(plugin_id: str) -> Path:
    """插件跨更新保留数据位（PLUGIN_DATA，§1.3；S2b 消费，S1 仅路径生成）。"""
    if not _CAPABILITY_ID_RE.match(plugin_id):
        raise ValueError(f"非法插件 ID（须 {ACCOUNT_KEY_PATTERN}）：{plugin_id!r}")
    return data_root() / "plugin-data" / plugin_id


def managed_bin_dir() -> Path:
    """CLI shim 目录（managed-bin，§1.3/§3.20.7；内核 spawn PATH 前置）。"""
    return data_root() / "managed-bin"


def quarantine_dir() -> Path:
    return data_root() / "quarantine"


def logs_dir() -> Path:
    return data_root() / "logs"


def crash_dir() -> Path:
    return data_root() / "crash"


def tmp_dir() -> Path:
    return data_root() / "tmp"


def capability_downloads_dir() -> Path:
    return data_root() / "cache" / "capability-downloads"


def import_staging_dir() -> Path:
    return data_root() / "cache" / "import-staging"


def update_staging_dir() -> Path:
    return data_root() / "cache" / "update-staging"


def local_data_clear_file() -> Path:
    return data_root() / "local-data-clear.json"


def account_notification_state_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "notification-state.json"


def account_personal_preference_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "personal-preference.json"


def account_user_hooks_file(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "hooks" / "hooks.json"


def account_hook_data_dir(account_id: str) -> Path:
    if not _ACCOUNT_KEY_RE.match(account_id):
        raise ValueError(f"非法账号键（须 {ACCOUNT_KEY_PATTERN}）：{account_id!r}")
    return account_dir(account_id) / "hook-data"
'''

TS_TEMPLATE = '''// 运行时数据根路径常量（生成物：tools/gen_runtime_paths.py；真源=software-design/data-root.md §1.3，勿手改）
// 数据根：env UWORK_DATA_ROOT 覆盖；无 env 时开发（未打包）用 ~/.uwork-dev，生产用 ~/.uwork
import { homedir } from "node:os";
import path from "node:path";
import { app } from "electron";

export const ACCOUNT_KEY_PATTERN = /^[a-z2-7]{12}$/;

const CAPABILITY_KINDS = new Set(["skills", "connectors", "plugins"]);

export function dataRoot(): string {
  const env = process.env.UWORK_DATA_ROOT;
  if (env) return env;
  return path.join(homedir(), app.isPackaged ? ".uwork" : ".uwork-dev");
}

export function accountsRoot(): string {
  return path.join(dataRoot(), "accounts");
}

export function accountDir(accountId: string): string {
  if (!ACCOUNT_KEY_PATTERN.test(accountId)) {
    throw new Error(`非法账号键（须 ^[a-z2-7]{12}$）：${accountId}`);
  }
  return path.join(accountsRoot(), accountId);
}

export function sessionReadFile(accountId: string): string {
  return path.join(accountDir(accountId), "session-read.json");
}

export function capabilitiesDir(kind: string): string {
  if (!CAPABILITY_KINDS.has(kind)) {
    throw new Error(`非法能力种类（须 skills/connectors/plugins）：${kind}`);
  }
  return path.join(dataRoot(), "capabilities", kind);
}

export function pluginDataDir(pluginId: string): string {
  if (!ACCOUNT_KEY_PATTERN.test(pluginId)) {
    throw new Error(`非法插件 ID（须 ^[a-z2-7]{12}$）：${pluginId}`);
  }
  return path.join(dataRoot(), "plugin-data", pluginId);
}

export function managedBinDir(): string {
  return path.join(dataRoot(), "managed-bin");
}

export function quarantineDir(): string {
  return path.join(dataRoot(), "quarantine");
}

export function logsDir(): string {
  return path.join(dataRoot(), "logs");
}

export function crashDir(): string {
  return path.join(dataRoot(), "crash");
}

export function tmpDir(): string {
  return path.join(dataRoot(), "tmp");
}

export function capabilityDownloadsDir(): string {
  return path.join(dataRoot(), "cache", "capability-downloads");
}

export function importStagingDir(): string {
  return path.join(dataRoot(), "cache", "import-staging");
}

export function updateStagingDir(): string {
  return path.join(dataRoot(), "cache", "update-staging");
}

export function localDataClearFile(): string {
  return path.join(dataRoot(), "local-data-clear.json");
}

export function accountNotificationStateFile(accountId: string): string {
  return path.join(accountDir(accountId), "notification-state.json");
}

export function accountPersonalPreferenceFile(accountId: string): string {
  return path.join(accountDir(accountId), "personal-preference.json");
}

export function accountUserHooksFile(accountId: string): string {
  return path.join(accountDir(accountId), "hooks", "hooks.json");
}

export function accountHookDataDir(accountId: string): string {
  return path.join(accountDir(accountId), "hook-data");
}
'''


def _norm(path: str) -> str:
    return _PLACEHOLDER.sub("<*>", path)


def design_tree_paths() -> set[str]:
    lines = DESIGN_MD.read_text(encoding="utf-8").splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("## 1.3 "))
    open_i = next(i for i in range(start, len(lines)) if lines[i].strip().startswith("```"))
    close_i = next(i for i in range(open_i + 1, len(lines)) if lines[i].strip() == "```")
    stack: list[str] = []
    entries: set[str] = set()
    for line in lines[open_i + 1 : close_i]:
        m = _TREE_LINE.match(line)
        if not m:
            continue
        depth = len(m.group(1)) // 4 + 1
        raw = m.group(2).split("#")[0].strip()
        while len(stack) >= depth:
            stack.pop()
        base = "".join(stack)
        parts = [p.strip() for p in raw.split("·") if p.strip()]
        for name in parts:
            entries.add(_norm(base + name))
        if len(parts) == 1 and parts[0].endswith("/"):
            stack.append(parts[0])
    return entries


def ensure_tree_matches_spec() -> None:
    tree = design_tree_paths()
    spec = {_norm(p) for p in SPEC}
    missing = sorted(tree - spec)
    if missing:
        print("设计 §1.3 树中出现清单外路径（先改设计登记、再更新生成器清单）：", file=sys.stderr)
        for p in missing:
            print(f"  {p}", file=sys.stderr)
        raise SystemExit(1)


def main() -> None:
    parser = argparse.ArgumentParser(description="runtime_paths 双端生成器")
    parser.add_argument("--check", action="store_true", help="只比对不写盘")
    args = parser.parse_args()
    ensure_tree_matches_spec()
    for out, content in ((PY_OUT, PY_TEMPLATE), (TS_OUT, TS_TEMPLATE)):
        if args.check:
            if not out.exists() or out.read_text(encoding="utf-8") != content:
                print(f"生成物与最新输出不一致：{out}", file=sys.stderr)
                raise SystemExit(1)
        else:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(content, encoding="utf-8")
            print(f"已生成 {out.relative_to(REPO)}")


if __name__ == "__main__":
    main()
