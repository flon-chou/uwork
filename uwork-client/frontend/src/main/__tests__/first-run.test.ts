// T-d09（US-CLI-49/51 前置）：首启建目录不报错＋旧根检测只读（迁移引导位——
// MigrationWizard 由泳道 b 承载，本模块只提供检测与挂接点）。§1.7 首次启动行：
// 只读检测旧根并引导能力迁移；登录后按 account_id 创建（账号层不预建）。

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureDataRoot, legacyRootHint } from "../first-run";

let dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "uwork-firstrun-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("首启与旧根检测（T-d09）", () => {
  it("首启建目录不报错且幂等（重复调用无副作用）", () => {
    const root = tempDir();
    expect(() => ensureDataRoot(root)).not.toThrow();
    expect(existsSync(root)).toBe(true);
    expect(() => ensureDataRoot(root)).not.toThrow();
  });

  it("旧根（~/.workdeck 或指定路径）存在→迁移引导位触发", () => {
    const legacy = tempDir();
    mkdirSync(path.join(legacy, "skills"), { recursive: true });
    expect(legacyRootHint(legacy)).toBe(true);
  });

  it("旧根不存在→不触发；旧根存在但为空目录→不误报（无能力可迁）", () => {
    const empty = tempDir();
    expect(legacyRootHint(empty)).toBe(false);
    expect(legacyRootHint(path.join(tempDir(), "no-such-legacy"))).toBe(false);
  });

  it("旧根检测只读（哨兵文件原样存在——检测不写入旧根）", () => {
    const legacy = tempDir();
    writeFileSync(path.join(legacy, "sentinel"), "legacy-data");
    legacyRootHint(legacy);
    expect(require("node:fs").readFileSync(path.join(legacy, "sentinel"), "utf8")).toBe("legacy-data");
  });
});
