import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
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
}));

vi.mock("node:child_process", () => ({
  spawn: () => {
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
}));
vi.mock("../port-check", () => ({ isPortFree: async () => true }));

import { KernelSupervisor } from "../kernel";

describe("KernelSupervisor 就绪回调", () => {
  beforeEach(() => {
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
