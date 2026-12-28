import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  env: null as Record<string, string> | null,
}));

vi.mock("node:child_process", () => ({
  spawn: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
    mocks.env = options.env;
    const child = new EventEmitter() as EventEmitter & {
      exitCode: number | null;
      stderr: EventEmitter;
      kill: () => boolean;
    };
    child.exitCode = null;
    child.stderr = new EventEmitter();
    child.kill = () => {
      child.exitCode = 0;
      child.emit("exit", 0);
      return true;
    };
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
import { ARTIFACT_PUBLIC_KEY } from "../artifact-key";

describe("内核平台公钥注入", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-kernel-key-"));
    mocks.env = null;
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(mocks.root, { recursive: true, force: true });
    delete process.env.UWORK_PLATFORM_PUBLIC_KEY;
  });

  it("缺省注入内置制品公钥", async () => {
    const supervisor = new KernelSupervisor();
    await supervisor.start("account-a");
    expect(mocks.env?.UWORK_PLATFORM_PUBLIC_KEY).toBe(ARTIFACT_PUBLIC_KEY);
    await supervisor.stop();
  });

  it("环境变量覆盖内置常量", async () => {
    process.env.UWORK_PLATFORM_PUBLIC_KEY = "env-override-key";
    const supervisor = new KernelSupervisor();
    await supervisor.start("account-a");
    expect(mocks.env?.UWORK_PLATFORM_PUBLIC_KEY).toBe("env-override-key");
    await supervisor.stop();
  });
});