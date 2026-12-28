import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  child: null as unknown as EventEmitter & {
    exitCode: number | null;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  },
  spawnOptions: null as null | { env?: Record<string, string> },
}));

vi.mock("node:child_process", () => ({
  spawn: (_command: string, _args: string[], options?: { env?: Record<string, string> }) => {
    mocks.spawnOptions = options ?? null;
    const child = new EventEmitter() as typeof mocks.child;
    child.exitCode = null;
    child.stderr = new EventEmitter();
    child.kill = vi.fn(() => {
      child.exitCode = 0;
      child.emit("exit", 0);
      return true;
    });
    mocks.child = child;
    return child;
  },
}));
vi.mock("../paths", () => ({
  dataRoot: () => mocks.root,
  logsDir: () => `${mocks.root}/logs`,
  crashDir: () => `${mocks.root}/crash`,
  tmpDir: () => `${mocks.root}/tmp`,
  managedBinDir: () => `${mocks.root}/managed-bin`,
}));
vi.mock("../port-check", () => ({ isPortFree: async () => true }));

import { KernelSupervisor } from "../kernel";

describe("KernelSupervisor 就绪回调", () => {
  beforeEach(() => {
    mocks.spawnOptions = null;
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-kernel-ready-"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("健康检查通过后先通知当前账号再返回端口", async () => {
    const supervisor = new KernelSupervisor();
    const onReady = vi.fn(async (_accountId: string | null) => {});
    supervisor.onReady = onReady;

    const port = await supervisor.start("account-a");

    expect(port).toBeGreaterThan(0);
    expect(onReady).toHaveBeenCalledWith("account-a");
    await supervisor.stop();
  });
});

describe("KernelSupervisor spawn PATH 前置 managed-bin", () => {
  it("内核 spawn env 的 PATH 以 managed-bin 目录开头且目录已创建", async () => {
    mocks.spawnOptions = null;
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-kernel-path-"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const supervisor = new KernelSupervisor();
    await supervisor.start("account-a");
    const opts = mocks.spawnOptions as { env?: Record<string, string> } | null;
    const env = opts?.env ?? {};
    const first = (env.PATH ?? "").split(path.delimiter)[0];
    expect(first).toBe(`${mocks.root}/managed-bin`);
    expect(existsSync(`${mocks.root}/managed-bin`)).toBe(true);
    await supervisor.stop();
    rmSync(mocks.root, { recursive: true, force: true });
  });
});
