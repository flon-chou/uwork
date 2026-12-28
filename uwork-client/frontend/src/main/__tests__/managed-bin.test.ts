import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("../auth", () => ({ kernelTicketJson: vi.fn() }));

import {
  buildShimContent,
  materializeManagedBin,
  prependManagedBin,
  refreshManagedBin,
  shimFileName,
  type ManagedBinEntry,
} from "../managed-bin";

function writeBin(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, "#!/bin/sh\necho ok\n", { mode: 0o755 });
  return file;
}

describe("managed-bin 注册表与 shim", () => {
  let root = "";
  let binDir = "";
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uw-managed-bin-"));
    binDir = path.join(root, "managed-bin");
  });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("prependManagedBin 前置稳定目录并去重", () => {
    expect(prependManagedBin("/data/managed-bin", "/usr/bin:/bin"))
      .toBe("/data/managed-bin:/usr/bin:/bin");
    expect(prependManagedBin("/data/managed-bin", "/data/managed-bin:/usr/bin"))
      .toBe("/data/managed-bin:/usr/bin");
    expect(prependManagedBin("/data/managed-bin", undefined)).toBe("/data/managed-bin");
  });

  it("POSIX/Windows shim 内容：真 bin exec、非密钥 env 与默认 args", () => {
    const entry: ManagedBinEntry = {
      name: "dingtalk", binPath: "/abs/plugin/bin/dingtalk-cli",
      args: ["--profile", "default"], env: { DINGTALK_ENV: "prod", BAD: "x" },
    };
    const posix = buildShimContent(entry, "darwin");
    expect(posix).toContain("#!/bin/sh");
    expect(posix).toContain("DINGTALK_ENV='prod'");
    expect(posix).toContain("exec '/abs/plugin/bin/dingtalk-cli' \"$@\" '--profile' 'default'");
    expect(shimFileName("dingtalk", "win32")).toBe("dingtalk.cmd");
    const win = buildShimContent(entry, "win32");
    expect(win).toContain("@echo off");
    expect(win).toContain("\\abs\\plugin\\bin\\dingtalk-cli");
    expect(win).toContain('%* "--profile" "default"');
  });

  it("materialize 写入 shim 与 0600 registry 快照，停用即撤 shim", () => {
    const bin = writeBin(path.join(root, "plugin"), "dingtalk-cli");
    const first = materializeManagedBin(binDir, [{
      name: "dingtalk", binPath: bin, args: ["--json"], env: { PROFILE: "default" },
      pluginId: "pluginbbbb22", componentPath: "com.uwork/cli/cli.json",
    }]);
    expect(first.ok).toBe(true);
    expect(first.written).toEqual(["dingtalk"]);
    const shim = path.join(binDir, "dingtalk");
    expect(statSync(shim).mode & 0o111).toBeGreaterThan(0);
    expect(readFileSync(shim, "utf8")).toContain(`exec '${bin}' \"$@\" '--json'`);
    const snapshotPath = path.join(binDir, "registry.json");
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(snapshot.entries[0]).toMatchObject({
      name: "dingtalk", bin_path: bin, shim_path: shim,
      plugin_id: "pluginbbbb22", component_path: "com.uwork/cli/cli.json",
    });
    expect(statSync(snapshotPath).mode & 0o777).toBe(0o600);

    const second = materializeManagedBin(binDir, []);
    expect(second.ok).toBe(true);
    expect(second.removed).toEqual(["dingtalk"]);
    expect(existsSync(shim)).toBe(false);
    expect(JSON.parse(readFileSync(snapshotPath, "utf8")).entries).toEqual([]);
  });

  it("同名冲突双方都不物化并显式列冲突", () => {
    const binA = writeBin(path.join(root, "a"), "tool-a");
    const binB = writeBin(path.join(root, "b"), "tool-b");
    const result = materializeManagedBin(binDir, [
      { name: "same", binPath: binA, args: [], env: {}, pluginId: "p1" },
      { name: "same", binPath: binB, args: [], env: {}, pluginId: "p2" },
    ]);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual([]);
    expect(result.conflicts).toEqual([{ name: "same", owners: ["p1", "p2"] }]);
    expect(existsSync(path.join(binDir, "same"))).toBe(false);
  });

  it("非法条目（缺 bin/非绝对路径/坏名）跳过不阻断", () => {
    const bin = writeBin(path.join(root, "plugin"), "ok-cli");
    const result = materializeManagedBin(binDir, [
      { name: "missing", binPath: path.join(root, "nope"), args: [], env: {} },
      { name: "rel", binPath: "relative/path", args: [], env: {} },
      { name: "Bad Name", binPath: bin, args: [], env: {} },
      { name: "ok", binPath: bin, args: [], env: { "BAD-KEY": "x", GOOD: "y" } },
    ]);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual(["ok"]);
    expect(readFileSync(path.join(binDir, "ok"), "utf8")).toContain("GOOD='y'");
    expect(readFileSync(path.join(binDir, "ok"), "utf8")).not.toContain("BAD-KEY");
  });

  it("refreshManagedBin 解析内核注册表（只取 available）", async () => {
    const bin = writeBin(path.join(root, "plugin"), "demo-cli");
    const fetchRegistry = vi.fn(async () => ({
      status: 200,
      body: {
        entries: [
          { name: "demo-cli", plugin_id: "pluginbbbb22", component_path: "com.uwork/cli/cli.json",
            bin_path: bin, args: ["--x"], env: { A: "1" }, available: true },
          { name: "missing", plugin_id: "p2", bin_path: "", args: [], env: {}, available: false },
        ],
      },
    }));
    const result = await refreshManagedBin(binDir, fetchRegistry);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual(["demo-cli"]);
    expect(readFileSync(path.join(binDir, "demo-cli"), "utf8")).toContain(`exec '${bin}'`);
  });

  it("内核注册表不可达/非 200 不清空既有 shim", async () => {
    const bin = writeBin(path.join(root, "plugin"), "demo-cli");
    materializeManagedBin(binDir, [{ name: "demo-cli", binPath: bin, args: [], env: {} }]);
    const failed = await refreshManagedBin(binDir, async () => ({ status: 503, body: {} }));
    expect(failed.ok).toBe(false);
    expect(existsSync(path.join(binDir, "demo-cli"))).toBe(true);
    const thrown = await refreshManagedBin(binDir, async () => { throw new Error("down"); });
    expect(thrown.ok).toBe(false);
    expect(existsSync(path.join(binDir, "demo-cli"))).toBe(true);
  });
});
