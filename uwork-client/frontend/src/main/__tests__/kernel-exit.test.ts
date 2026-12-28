import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY = "qz4m2xk7ab3c";

const mocks = vi.hoisted(() => ({
  root: "",
  child: null as unknown as EventEmitter & {
    exitCode: number | null;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  },
  env: null as Record<string, string> | null,
  fetchCalls: [] as Array<{ url: string; init?: RequestInit }>,
}));

vi.mock("node:child_process", () => ({
  spawn: (_cmd: string, _args: string[], options: { env: Record<string, string> }) => {
    mocks.env = options.env;
    const child = new EventEmitter() as typeof mocks.child;
    child.exitCode = null;
    child.stderr = new EventEmitter();
    child.kill = vi.fn(() => {
      child.exitCode = 0;
      child.emit("exit", 0, null);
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
import { isTraceId } from "../../shared/safe-ids";

function logsPath(): string {
  return path.join(mocks.root, "logs");
}

function readMainLog(): string {
  return readFileSync(path.join(logsPath(), "main.log"), "utf8");
}

describe("KernelSupervisor 生命周期、出站 trace 与退出证据", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-kernel-exit-"));
    mocks.child = null as unknown as typeof mocks.child;
    mocks.env = null;
    mocks.fetchCalls = [];
    delete process.env.UWORK_LOG_LEVEL;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        mocks.fetchCalls.push({
          url: typeof url === "string" ? url : String(url),
          init,
        });
        return new Response("{}", { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.UWORK_LOG_LEVEL;
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("健康检查与 request 出站都带合法 X-UWork-Trace-Id 且保留原 headers", async () => {
    const supervisor = new KernelSupervisor();
    await supervisor.start(KEY);
    await supervisor.request("/health", {
      method: "POST",
      headers: { authorization: "Bearer x" },
    });
    await supervisor.stop();

    expect(mocks.fetchCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of mocks.fetchCalls) {
      const headers = new Headers(call.init?.headers);
      expect(isTraceId(headers.get("x-uwork-trace-id"))).toBe(true);
    }
    const explicit = mocks.fetchCalls.find(
      (call) =>
        call.url.endsWith("/health")
        && new Headers(call.init?.headers).get("authorization") === "Bearer x",
    );
    expect(explicit).toBeDefined();
    expect(explicit?.init?.method).toBe("POST");
  });

  it("异常退出写 kernel-exit 安全证据且日志无 stderr 原文", async () => {
    const supervisor = new KernelSupervisor();
    await supervisor.start(KEY);
    mocks.child.stderr.emit("data", Buffer.from("用户正文 marker-secret", "utf8"));
    mocks.child.exitCode = 1;
    mocks.child.emit("exit", 1, null);

    const evidenceFile = path.join(logsPath(), "kernel-exit.log");
    expect(existsSync(evidenceFile)).toBe(true);
    const evidence = readFileSync(evidenceFile, "utf8");
    expect(evidence).toContain("kernel.exit");
    expect(evidence).toContain(`account_key=${KEY}`);
    expect(evidence).toContain("exit_code=1");
    expect(evidence).toContain("stderr_tail_bytes=");
    expect(evidence).not.toContain("marker-secret");
    expect(evidence).not.toContain("用户正文");

    const log = readMainLog();
    expect(log).toContain("ERROR main kernel.exit");
    expect(log).not.toContain("marker-secret");
    expect(log).not.toContain("用户正文");
  });

  it("正常 stop() 不写异常证据且记启停事件", async () => {
    const supervisor = new KernelSupervisor();
    await supervisor.start(KEY);
    await supervisor.stop();

    expect(existsSync(path.join(logsPath(), "kernel-exit.log"))).toBe(false);
    expect(readdirSync(logsPath()).filter((name) => name.startsWith("kernel-exit"))).toEqual([]);
    const log = readMainLog();
    expect(log).toContain("kernel.start");
    expect(log).toContain("kernel.ready");
    expect(log).toContain("kernel.stop");
    expect(log).not.toContain("kernel.exit");
  });

  it("spawn env 透传归一后的 UWORK_LOG_LEVEL", async () => {
    process.env.UWORK_LOG_LEVEL = "debug";
    const supervisor = new KernelSupervisor();
    await supervisor.start(KEY);
    expect(mocks.env?.UWORK_LOG_LEVEL).toBe("DEBUG");
    await supervisor.stop();

    process.env.UWORK_LOG_LEVEL = "marker-invalid";
    await supervisor.start(KEY);
    expect(mocks.env?.UWORK_LOG_LEVEL).toBe("INFO");
    await supervisor.stop();
  });
});
