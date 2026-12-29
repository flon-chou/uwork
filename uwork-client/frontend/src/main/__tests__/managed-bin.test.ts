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

const launch = {
  kernelUrl: "http://127.0.0.1:18123",
  launcherCommand: ["/opt/uwork/uwork-connector-launch"],
};

function entryWithLaunch(
  overrides: Partial<ManagedBinEntry> & Pick<ManagedBinEntry, "name" | "binPath">,
): ManagedBinEntry {
  return {
    args: [],
    env: {},
    spawnToken: "scoped-token-1",
    ...launch,
    ...overrides,
  };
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

  it("POSIX/Windows shim 调用启动器并按作用域令牌取凭证", () => {
    const entry = entryWithLaunch({
      name: "dingtalk",
      binPath: "/abs/plugin/bin/dingtalk-cli",
      args: ["--profile", "default"],
      env: { DINGTALK_ENV: "prod" },
    });
    const posix = buildShimContent(entry, "darwin");
    expect(posix).toContain("#!/bin/sh");
    expect(posix).toContain(
      "exec '/opt/uwork/uwork-connector-launch' '--kernel-url=http://127.0.0.1:18123' "
      + "'--cli' '--spawn-token=scoped-token-1' '--' \"$@\"",
    );
    expect(posix).not.toContain("DINGTALK_ENV");
    expect(posix).not.toContain("/abs/plugin/bin/dingtalk-cli");
    expect(shimFileName("dingtalk", "win32")).toBe("dingtalk.cmd");
    const win = buildShimContent(entry, "win32");
    expect(win).toContain("@echo off");
    expect(win).toContain("--cli");
    expect(win).toContain("--spawn-token=scoped-token-1");
    expect(win).toContain("%*");
  });

  it("缺启动器元数据时拒绝生成 shim", () => {
    const entry: ManagedBinEntry = {
      name: "dingtalk",
      binPath: "/abs/plugin/bin/dingtalk-cli",
      args: [],
      env: {},
    };
    expect(() => buildShimContent(entry, "darwin")).toThrow();
  });

  it("materialize 写入启动器 shim 与 0600 registry 快照（快照零令牌），停用即撤 shim", () => {
    const bin = writeBin(path.join(root, "plugin"), "dingtalk-cli");
    const first = materializeManagedBin(binDir, [entryWithLaunch({
      name: "dingtalk", binPath: bin, args: ["--json"], env: { PROFILE: "default" },
      pluginId: "pluginbbbb22", componentPath: "com.uwork/cli/cli.json",
    })]);
    expect(first.ok).toBe(true);
    expect(first.written).toEqual(["dingtalk"]);
    const shim = path.join(binDir, "dingtalk");
    expect(statSync(shim).mode & 0o111).toBeGreaterThan(0);
    const shimText = readFileSync(shim, "utf8");
    expect(shimText).toContain("/opt/uwork/uwork-connector-launch");
    expect(shimText).toContain("'--spawn-token=scoped-token-1'");
    expect(shimText).toContain("\"$@\"");
    const snapshotPath = path.join(binDir, "registry.json");
    const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8")) as {
      entries: Array<Record<string, unknown>>;
    };
    expect(snapshot.entries[0]).toMatchObject({
      name: "dingtalk", shim_path: shim,
      plugin_id: "pluginbbbb22", component_path: "com.uwork/cli/cli.json",
    });
    expect(JSON.stringify(snapshot)).not.toContain("scoped-token-1");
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
      entryWithLaunch({ name: "same", binPath: binA, pluginId: "p1" }),
      entryWithLaunch({ name: "same", binPath: binB, pluginId: "p2" }),
    ]);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual([]);
    expect(result.conflicts).toEqual([{ name: "same", owners: ["p1", "p2"] }]);
    expect(existsSync(path.join(binDir, "same"))).toBe(false);
  });

  it("非法条目（缺 bin/缺启动器元数据/坏名）跳过不阻断", () => {
    const bin = writeBin(path.join(root, "plugin"), "ok-cli");
    const result = materializeManagedBin(binDir, [
      { name: "missing", binPath: path.join(root, "nope"), args: [], env: {}, ...launch,
        spawnToken: "t" },
      { name: "rel", binPath: "relative/path", args: [], env: {}, ...launch, spawnToken: "t" },
      { name: "Bad Name", binPath: bin, args: [], env: {}, ...launch, spawnToken: "t" },
      { name: "no-launch", binPath: bin, args: [], env: {} },
      entryWithLaunch({ name: "ok", binPath: bin, env: { "BAD-KEY": "x", GOOD: "y" } }),
    ]);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual(["ok"]);
    const snapshot = JSON.parse(readFileSync(path.join(binDir, "registry.json"), "utf8"));
    expect(snapshot.entries[0].env).toEqual({ GOOD: "y" });
  });

  it("refreshManagedBin 解析内核注册表（只取 available 且含启动元数据）", async () => {
    const bin = writeBin(path.join(root, "plugin"), "demo-cli");
    const fetchRegistry = vi.fn(async () => ({
      status: 200,
      body: {
        launch: { kernel_url: "http://127.0.0.1:18999", command: ["/opt/launch"] },
        entries: [
          { name: "demo-cli", plugin_id: "pluginbbbb22",
            component_path: "com.uwork/cli/cli.json",
            bin_path: bin, args: ["--x"], env: { A: "1" }, available: true,
            spawn_token: "token-abc" },
          { name: "missing", plugin_id: "p2", bin_path: "", args: [], env: {},
            available: false },
        ],
      },
    }));
    const result = await refreshManagedBin(binDir, fetchRegistry);
    expect(result.ok).toBe(true);
    expect(result.written).toEqual(["demo-cli"]);
    const shim = readFileSync(path.join(binDir, "demo-cli"), "utf8");
    expect(shim).toContain("'/opt/launch' '--kernel-url=http://127.0.0.1:18999'");
    expect(shim).toContain("'--spawn-token=token-abc'");
  });

  it("内核注册表不可达/非 200/缺启动器信息不清空既有 shim", async () => {
    const bin = writeBin(path.join(root, "plugin"), "demo-cli");
    materializeManagedBin(binDir, [entryWithLaunch({ name: "demo-cli", binPath: bin })]);
    const failed = await refreshManagedBin(binDir, async () => ({ status: 503, body: {} }));
    expect(failed.ok).toBe(false);
    expect(existsSync(path.join(binDir, "demo-cli"))).toBe(true);
    const missingLaunch = await refreshManagedBin(
      binDir, async () => ({ status: 200, body: { entries: [] } }));
    expect(missingLaunch.ok).toBe(false);
    expect(existsSync(path.join(binDir, "demo-cli"))).toBe(true);
    const thrown = await refreshManagedBin(binDir, async () => { throw new Error("down"); });
    expect(thrown.ok).toBe(false);
    expect(existsSync(path.join(binDir, "demo-cli"))).toBe(true);
  });
});
