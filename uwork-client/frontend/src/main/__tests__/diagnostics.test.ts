import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  logs: "",
  crash: "",
  tmp: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  setPath: vi.fn(),
  exit: vi.fn(),
  crashStart: vi.fn(),
  lastCrash: null as { date: Date; id: string } | null,
}));

vi.mock("electron", () => ({
  app: {
    setPath: mocks.setPath,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      mocks.appListeners.set(event, listener);
    },
    exit: mocks.exit,
  },
  crashReporter: {
    start: mocks.crashStart,
    getLastCrashReport: () => mocks.lastCrash,
  },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
  },
}));

vi.mock("../paths", () => ({
  logsDir: () => mocks.logs,
  crashDir: () => mocks.crash,
  tmpDir: () => mocks.tmp,
}));

async function loadDiagnostics() {
  vi.resetModules();
  const logging = await import("../logging");
  const cleanup = await import("../log-cleanup");
  const diagnostics = await import("../diagnostics");
  return { ...logging, ...cleanup, ...diagnostics };
}

function mainLogContent(): string {
  return readFileSync(path.join(mocks.logs, "main.log"), "utf8");
}

describe("主进程诊断装配", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-diagnostics-"));
    mocks.logs = path.join(mocks.root, "logs");
    mocks.crash = path.join(mocks.root, "crash");
    mocks.tmp = path.join(mocks.root, "tmp");
    mocks.handlers.clear();
    mocks.appListeners.clear();
    mocks.setPath.mockClear();
    mocks.exit.mockClear();
    mocks.crashStart.mockClear();
    mocks.lastCrash = null;
    delete process.env.UWORK_LOG_LEVEL;
  });

  afterEach(() => {
    delete process.env.UWORK_LOG_LEVEL;
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("装配 crashReporter、清理过旧崩溃并据 kernel-exit 标记上次异常退出", async () => {
    const mod = await loadDiagnostics();
    mkdirSync(mocks.logs, { recursive: true });
    writeFileSync(path.join(mocks.logs, "kernel-exit-qz4m2xk7ab3c.log"), "evidence");
    mkdirSync(mocks.crash, { recursive: true });
    const old = path.join(mocks.crash, "old.dmp");
    writeFileSync(old, "x".repeat(100));
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    utimesSync(old, eightDaysAgo, eightDaysAgo);

    mod.configureMainLogging();
    mod.installMainDiagnostics();

    expect(mocks.setPath).toHaveBeenCalledWith("crashDumps", mocks.crash);
    expect(mocks.crashStart).toHaveBeenCalledWith({ uploadToServer: false });
    expect(existsSync(old)).toBe(false);
    expect(mod.wasPreviousExitAbnormal()).toBe(true);
    const content = mainLogContent();
    expect(content).toContain("app.previous_exit_abnormal");
    expect(content).toContain("kernel_exit=true");
    expect(content).toContain("crash_report=false");
  });

  it("getLastCrashReport 非空标记异常；正常退出标记存在时不标记", async () => {
    let mod = await loadDiagnostics();
    mocks.lastCrash = { date: new Date(), id: "crash-1" };
    mod.configureMainLogging();
    mod.installMainDiagnostics();
    expect(mod.wasPreviousExitAbnormal()).toBe(true);
    let content = mainLogContent();
    expect(content).toContain("crash_report=true");
    expect(content).toContain("kernel_exit=false");

    rmSync(mocks.logs, { recursive: true, force: true });
    mod = await loadDiagnostics();
    mod.writeCleanExitMarker();
    mod.configureMainLogging();
    mod.installMainDiagnostics();
    expect(mod.wasPreviousExitAbnormal()).toBe(false);
    expect(mod.consumeCleanExitMarker()).toBe(false);
    const logPath = path.join(mocks.logs, "main.log");
    content = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
    expect(content).not.toContain("app.previous_exit_abnormal");
  });

  it("sanitizeRendererErrorReport 只保留错误名/首帧/去查询串路由，非对象返回 null", async () => {
    const { sanitizeRendererErrorReport } = await loadDiagnostics();
    expect(sanitizeRendererErrorReport(null)).toBeNull();
    expect(sanitizeRendererErrorReport("marker-secret")).toBeNull();
    expect(sanitizeRendererErrorReport([1, 2])).toBeNull();

    const report = sanitizeRendererErrorReport({
      error_name: "TypeError",
      frame: "Error: marker-secret\n    at Broken (http://localhost/src/App.tsx?token=secret:10:5)\n    at second (http://localhost/b.ts:2:1)",
      route: "/chat/session-abc?token=secret#frag",
      message: "marker-secret",
      stack: "full-stack-marker",
    });
    expect(report).toEqual({
      error_name: "TypeError",
      frame: "at Broken (http://localhost/src/App.tsx)",
      route: "/chat",
    });
    expect(JSON.stringify(report)).not.toContain("secret");

    const normalFrame = sanitizeRendererErrorReport({
      error_name: "RangeError",
      frame: "at load (file:///app/renderer/index.js:12:3)",
      route: "/settings/models?theme=dark",
    });
    expect(normalFrame?.frame).toBe("at load (file:///app/renderer/index.js:12:3)");
    expect(normalFrame?.route).toBe("/settings/models");

    const fallback = sanitizeRendererErrorReport({
      error_name: "bad name!",
      frame: "x".repeat(400),
      route: "/unknown/path",
    });
    expect(fallback?.error_name).toBe("UnknownError");
    expect(fallback?.frame?.length).toBeLessThanOrEqual(160);
    expect(fallback?.route).toBe("/other");
    expect(sanitizeRendererErrorReport({ route: "/settings/secret-section" })?.route).toBe(
      "/settings",
    );
  });

  it("IPC 只接收白名单摘要并写 main.renderer 行", async () => {
    const mod = await loadDiagnostics();
    mod.configureMainLogging();
    mod.installMainDiagnostics();
    const handler = mocks.handlers.get("diagnostics:renderer-error");
    expect(handler).toBeDefined();

    handler?.(null, {
      error_name: "TypeError",
      frame: "Error: marker-secret\n    at Broken (http://localhost/src/App.tsx?token=secret:10:5)",
      route: "/chat/session-1?token=secret",
      message: "marker-secret",
      stack: "marker-stack",
    });
    const content = mainLogContent();
    expect(content).toContain("ERROR main.renderer renderer.error");
    expect(content).toContain("error=TypeError");
    expect(content).toContain("frame=");
    expect(content).toContain("route=/chat");
    expect(content).not.toContain("marker-secret");
    expect(content).not.toContain("marker-stack");
    expect(content).not.toContain("token=secret");

    handler?.(null, "not-an-object");
    expect(mainLogContent().split("renderer.error").length - 1).toBe(1);
  });

  it("render-process-gone/child-process-gone 只记安全字段", async () => {
    const mod = await loadDiagnostics();
    mod.configureMainLogging();
    mod.installMainDiagnostics();
    const renderGone = mocks.appListeners.get("render-process-gone");
    const childGone = mocks.appListeners.get("child-process-gone");
    expect(renderGone).toBeDefined();
    expect(childGone).toBeDefined();

    renderGone?.({}, {}, { reason: "crashed", exitCode: 1, extra: "marker-secret" });
    childGone?.(
      {},
      { type: "utility", reason: "killed", exitCode: 9, serviceName: "marker-secret" },
    );
    renderGone?.({}, {}, { reason: "bad reason marker-secret", exitCode: "x" });

    const content = mainLogContent();
    expect(content).toContain("renderer.process_gone reason=crashed exit_code=1");
    expect(content).toContain("child.process_gone type=utility reason=killed exit_code=9");
    expect(content).toContain("renderer.process_gone reason=unknown");
    expect(content).not.toContain("marker-secret");
  });

  it("markCleanExit 写正常退出标记并记 INFO 行", async () => {
    const mod = await loadDiagnostics();
    mod.configureMainLogging();
    mod.markCleanExit();

    expect(mod.consumeCleanExitMarker()).toBe(true);
    const content = mainLogContent();
    expect(content).toContain("INFO main app.exit");
  });
});
