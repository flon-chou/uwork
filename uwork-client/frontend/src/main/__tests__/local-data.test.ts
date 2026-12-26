import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const accountId = "qz4m2xk7ab3c";
const electronMocks = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
  app: { getPath: () => electronMocks.userData },
}));

const quiesceResult = { ok: true, blockers: [] as unknown[] };
const kernelState = {
  running: 0,
  waiting: 0,
  sealed: 0,
  installs: [] as unknown[],
  kb_jobs: [] as unknown[],
  unknown_occupancy: [] as unknown[],
};
const suspendMock = vi.hoisted(() => vi.fn(async () => {}));
const kernelRequests = vi.hoisted(() => [] as { path: string; init?: { headers?: unknown } }[]);

vi.mock("../auth", () => ({
  activeAccountId: () => accountId,
  supervisor: {
    account: "qz4m2xk7ab3c",
    ticket: (id: string) => `ticket-${id}`,
    request: async (requestPath: string, init?: { headers?: unknown }) => {
      kernelRequests.push({ path: requestPath, init });
      return {
        ok: true,
        json: async () => (requestPath.includes("state") ? kernelState : quiesceResult),
      };
    },
    stop: async () => undefined,
  },
  suspendAccountForLocalClear: suspendMock,
  beginLocalDataClearBoundary: vi.fn(),
  endLocalDataClearBoundary: vi.fn(),
}));

import {
  clearCategory,
  clearAccountData,
  continueClearOperation,
  getClearOperation,
  isOccupied,
  readKernelOccupancy,
  readLocalDataView,
  releasePath,
  reservePath,
  stopClearOperation,
} from "../local-data";
import { readClearOperation } from "../local-data-record";
import { loadDeviceSettings, saveDeviceSettings } from "../settings";

let dataRoot = "";

beforeEach(() => {
  dataRoot = mkdtempSync(path.join(tmpdir(), "uwork-local-data-"));
  process.env.UWORK_DATA_ROOT = dataRoot;
  electronMocks.userData = path.join(dataRoot, "userData");
  mkdirSync(electronMocks.userData, { recursive: true });
});

afterEach(() => {
  delete process.env.UWORK_DATA_ROOT;
  kernelRequests.length = 0;
  vi.clearAllMocks();
});

describe("占用登记入口", () => {
  it("登记后视为占用，释放后不再占用", () => {
    const target = path.join(dataRoot, "cache", "capability-downloads", "a.zip");
    expect(isOccupied(target)).toBe(false);
    reservePath(target);
    expect(isOccupied(target)).toBe(true);
    expect(isOccupied(path.join(target, "inner"))).toBe(true);
    releasePath(target);
    expect(isOccupied(target)).toBe(false);
  });
});

describe("分类统计与单清", () => {
  it("统计缓存占用并跳过占用文件", () => {
    const cache = path.join(dataRoot, "cache", "capability-downloads");
    mkdirSync(cache, { recursive: true });
    writeFileSync(path.join(cache, "free.bin"), "12345");
    const busy = path.join(cache, "busy.bin");
    writeFileSync(busy, "12345");
    reservePath(busy);

    const view = readLocalDataView();
    const cacheCategory = view.categories.find((item) => item.kind === "cache");
    expect(cacheCategory?.files).toBe(1);
    expect(cacheCategory?.skipped).toBeGreaterThan(0);

    const result = clearCategory("cache");
    expect(result.cleared_files).toBe(1);
    expect(result.skipped).toBeGreaterThan(0);
  });

  it("历史日志只删轮转文件，不动当前日志与退出证据", () => {
    const logs = path.join(dataRoot, "logs");
    mkdirSync(logs, { recursive: true });
    writeFileSync(path.join(logs, "main.log"), "current");
    writeFileSync(path.join(logs, "kernel.log"), "current");
    writeFileSync(path.join(logs, "kernel-exit.log"), "evidence");
    writeFileSync(path.join(logs, "main.log.1"), "rotated");
    const result = clearCategory("history_logs");
    expect(result.cleared_files).toBe(1);
    expect(readFileSync(path.join(logs, "main.log"), "utf8")).toBe("current");
    expect(readFileSync(path.join(logs, "kernel-exit.log"), "utf8")).toBe("evidence");
  });

  it("账号类别不可走单清通道", () => {
    expect(() => clearCategory("account")).toThrow();
  });
});

describe("当前账号清除与操作记录", () => {
  const guards = {
    exitSummary: async () => ({ unsaved_files: [], unsaved_unknown: false }),
  };

  it("读取内核占用与封账请求携带内核票据", async () => {
    await readKernelOccupancy();
    expect(kernelRequests[0]?.path).toBe("/v1/local-data/state");
    expect(new Headers(kernelRequests[0]?.init?.headers as HeadersInit).get("x-uwork-kernel-ticket"))
      .toBe(`ticket-${accountId}`);
    kernelRequests.length = 0;
    await clearAccountData(accountId, guards);
    const quiesce = kernelRequests.find((item) => item.path === "/v1/local-data/quiesce");
    expect(quiesce).toBeDefined();
    expect(new Headers(quiesce?.init?.headers as HeadersInit).get("x-uwork-kernel-ticket"))
      .toBe(`ticket-${accountId}`);
  });

  it("成功后移除操作记录；失败时保留记录", async () => {
    const result = await clearAccountData(accountId, guards);
    expect(result.failed).toBe(0);
    expect(readClearOperation()).toBeNull();

    quiesceResult.ok = false;
    const blocked = await clearAccountData(accountId, guards);
    expect(blocked.failed).toBe(1);
    expect(readClearOperation()).not.toBeNull();
    quiesceResult.ok = true;
  });

  it("存在未保存文件或无法确认时拒绝清除且不写记录", async () => {
    const unsaved = await clearAccountData(accountId, {
      exitSummary: async () => ({
        unsaved_files: [{ name: "a.md", path: "a.md" }],
        unsaved_unknown: false,
      }),
    });
    expect(unsaved.failed).toBe(1);
    expect(readClearOperation()).toBeNull();
    const unknown = await clearAccountData(accountId, {
      exitSummary: async () => ({ unsaved_files: [], unsaved_unknown: true }),
    });
    expect(unknown.failed).toBe(1);
    expect(readClearOperation()).toBeNull();
  });

  it("内核有在途任务或 KB 作业时拒绝清除且不写记录", async () => {
    kernelState.running = 1;
    const busy = await clearAccountData(accountId, guards);
    expect(busy.failed).toBe(1);
    expect(busy.message).toContain("正在执行");
    expect(readClearOperation()).toBeNull();
    kernelState.running = 0;
    kernelState.kb_jobs = [{ kb_id: "kb1", status: "indexing" }];
    const kbBusy = await clearAccountData(accountId, guards);
    expect(kbBusy.failed).toBe(1);
    expect(kbBusy.message).toContain("知识库");
    kernelState.kb_jobs = [];
  });

  it("停止清除后记录持久化为 stopped，续清被拒", async () => {
    quiesceResult.ok = false;
    await clearAccountData(accountId, guards);
    const operation = getClearOperation();
    expect(operation?.status).toBe("running");
    const stopped = stopClearOperation(operation!.operation_id);
    expect(stopped.status).toBe("stopped");
    expect(getClearOperation()?.status).toBe("stopped");
    await expect(continueClearOperation(operation!.operation_id)).rejects.toThrow();
    quiesceResult.ok = true;
  });

  it("操作 ID 不匹配时拒绝继续与停止", async () => {
    quiesceResult.ok = false;
    await clearAccountData(accountId, guards);
    expect(() => stopClearOperation("other-id")).toThrow();
    await expect(continueClearOperation("other-id")).rejects.toThrow();
    quiesceResult.ok = true;
  });

  it("继续清除不依赖已停止的内核，成功后移除记录且不留 .removed/.done 残留", async () => {
    quiesceResult.ok = false;
    await clearAccountData(accountId, guards);
    const operation = getClearOperation()!;
    quiesceResult.ok = true;
    const result = await continueClearOperation(operation.operation_id);
    expect(result.failed).toBe(0);
    expect(readClearOperation()).toBeNull();
  });

  it("白名单删除不误清其他账号/共享能力/设备身份/工作文件，且不留残留文件", async () => {
    const other = "t35mr2rnnqxc";
    const dirA = path.join(dataRoot, "accounts", accountId);
    const dirB = path.join(dataRoot, "accounts", other);
    const userData = electronMocks.userData;
    const seed = (file: string, content = "sentinel") => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    // 当前账号待清项
    seed(path.join(dirA, "engine.db"));
    seed(path.join(dirA, "platform.db-wal"));
    seed(path.join(dirA, "session-read.json"));
    seed(path.join(dirA, "notification-state.json"));
    seed(path.join(dirA, "personal-preference.json"));
    seed(path.join(dirA, ".personal-preference.json.abc123.tmp"));
    seed(path.join(dirA, "memory", "m1"));
    seed(path.join(dirA, "knowledge_bases", "kb1", "raw", "doc.txt"));
    seed(path.join(dirA, "capabilities", "skills", "s1", "SKILL.md"));
    seed(path.join(dirA, "skills", "derived", "SKILL.md"));
    seed(path.join(dirA, "agents", "ag1", "data", "state.json"));
    seed(path.join(dirA, "agents", "ag1", "skills", "s.md"));
    seed(path.join(dirA, "agents", "ag1", "sessions", "sess.json"));
    seed(path.join(dirA, "agents", "ag1", ".mcp", "mcp.json"));
    // 永不误清：其他账号、工作文件、agents 未知文件、共享能力、设备身份
    seed(path.join(dirB, "engine.db"));
    seed(path.join(dirB, "personal-preference.json"));
    seed(path.join(dirB, "memory", "m"));
    seed(path.join(dirA, "spaces", "sp1", "report.docx"));
    seed(path.join(dirA, "agents", "ag1", "user-note.txt"));
    seed(path.join(dataRoot, "capabilities", "skills", "shared", "SKILL.md"));
    seed(path.join(dataRoot, "device.json"));
    seed(path.join(dataRoot, "install.db"));
    // userData 密文：当前账号清理，其他账号与设备文件保留
    seed(path.join(userData, "auth-session.enc"));
    seed(path.join(userData, "auth-session.enc.7.tmp"));
    seed(path.join(userData, "gateway-tokens", `${accountId}.enc`));
    seed(path.join(userData, "gateway-tokens", `${other}.enc`));
    seed(path.join(userData, "connector-secrets", `${accountId}.enc`));
    seed(path.join(userData, "connector-secrets", `${accountId}.enc.tmp`));
    seed(path.join(userData, "custom-model-keys", `${accountId}.enc`));
    seed(path.join(userData, "custom-model-keys", `${other}.enc`));
    // 通知状态历史 .removed 残留
    seed(path.join(dirA, "notification-state.json.removed"));
    // 设备设置：只删当前账号 composer 映射
    saveDeviceSettings(dataRoot, {
      composer: {
        last_model_id: { [accountId]: "m-a", [other]: "m-b" },
        last_permission_mode: { [accountId]: "default", [other]: "bypass" },
      },
    });

    const result = await clearAccountData(accountId, {
      exitSummary: async () => ({ unsaved_files: [], unsaved_unknown: false }),
    });
    expect(result.failed).toBe(0);
    expect(readClearOperation()).toBeNull();

    // 当前账号白名单项已删除
    for (const removed of [
      path.join(dirA, "engine.db"), path.join(dirA, "platform.db-wal"),
      path.join(dirA, "memory"), path.join(dirA, "knowledge_bases"),
      path.join(dirA, "capabilities"), path.join(dirA, "skills"),
      path.join(dirA, "agents", "ag1", "data"),
      path.join(dirA, "agents", "ag1", "sessions"),
      path.join(dirA, "agents", "ag1", ".mcp"),
      path.join(dirA, "notification-state.json"),
      path.join(dirA, "notification-state.json.removed"),
      path.join(dirA, "personal-preference.json"),
      path.join(dirA, ".personal-preference.json.abc123.tmp"),
      path.join(userData, "auth-session.enc"),
      path.join(userData, "auth-session.enc.7.tmp"),
      path.join(userData, "gateway-tokens", `${accountId}.enc`),
      path.join(userData, "connector-secrets", `${accountId}.enc`),
      path.join(userData, "custom-model-keys", `${accountId}.enc`),
    ]) {
      expect(existsSync(removed), removed).toBe(false);
    }
    expect(existsSync(path.join(dataRoot, "local-data-clear.json"))).toBe(false);
    expect(readdirSync(dirA).filter((name) => name.startsWith(".personal-preference.json."))).toEqual([]);
    expect(existsSync(path.join(dataRoot, "local-data-clear.json.done"))).toBe(false);
    // 永不误清哨兵
    for (const kept of [
      path.join(dirB, "engine.db"), path.join(dirB, "memory", "m"),
      path.join(dirB, "personal-preference.json"),
      path.join(dirA, "spaces", "sp1", "report.docx"),
      path.join(dirA, "agents", "ag1", "user-note.txt"),
      path.join(dataRoot, "capabilities", "skills", "shared", "SKILL.md"),
      path.join(dataRoot, "device.json"), path.join(dataRoot, "install.db"),
      path.join(userData, "gateway-tokens", `${other}.enc`),
      path.join(userData, "custom-model-keys", `${other}.enc`),
    ]) {
      expect(existsSync(kept), kept).toBe(true);
    }
    const settings = loadDeviceSettings(dataRoot).settings;
    expect(settings.composer?.last_model_id).toEqual({ [other]: "m-b" });
    expect(settings.composer?.last_permission_mode).toEqual({ [other]: "bypass" });
  });
});
