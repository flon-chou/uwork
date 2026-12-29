// 能力导入·传输暂存（泳道 F；C1 主进程仅暂存零解析）：zip/目录均复制入
// 数据根 cache/import-staging/（内核预览端点的 cache/ 白名单语义），越界源拒。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  kernelTicketJson: vi.fn(async () => ({ status: 200, body: {} })),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  dialog: { showOpenDialog: vi.fn() },
  app: { getPath: vi.fn(() => "/tmp") },
  BrowserWindow: { fromWebContents: vi.fn() },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer-token",
  authedJsonDirect: vi.fn(),
  kernelTicketJson: mocks.kernelTicketJson,
}));
vi.mock("../notifications", () => ({
  deliverBackgroundEvent: vi.fn(),
}));
vi.mock("../managed-bin", () => ({
  refreshManagedBinForAccount: vi.fn(async () => undefined),
}));

import { registerCapabilitiesIpc, stageIntoCache } from "../capabilities";

async function invokeHandler(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

describe("能力导入传输暂存（C1）", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uwork-import-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const insideCacheStaging = (staged: string): boolean => {
    const staging = `${path.join(path.resolve(root), "cache", "import-staging")}${path.sep}`;
    return path.resolve(staged).startsWith(staging);
  };

  it("zip 选件复制入 cache/import-staging 且字节一致", () => {
    const source = path.join(root, "source", "demo.zip");
    mkdirSync(path.dirname(source), { recursive: true });
    writeFileSync(source, "zip-bytes");
    const staged = stageIntoCache(source, "zip", root);
    expect(insideCacheStaging(staged)).toBe(true);
    expect(readFileSync(staged, "utf8")).toBe("zip-bytes");
    // 源件原样保留（复制而非移动）
    expect(readFileSync(source, "utf8")).toBe("zip-bytes");
  });

  it("目录选件整体复制入 cache/import-staging（含子目录资源）", () => {
    const source = path.join(root, "source", "my-skill");
    mkdirSync(path.join(source, "scripts"), { recursive: true });
    writeFileSync(path.join(source, "SKILL.md"), "---\nname: demo\n---\n");
    writeFileSync(path.join(source, "scripts", "run.py"), "print('ok')\n");
    const staged = stageIntoCache(source, "directory", root);
    expect(insideCacheStaging(staged)).toBe(true);
    expect(readFileSync(path.join(staged, "SKILL.md"), "utf8")).toContain("name: demo");
    expect(readFileSync(path.join(staged, "scripts", "run.py"), "utf8")).toContain("ok");
  });

  it("模式与选件类型不符拒", () => {
    const source = path.join(root, "source", "plain-dir");
    mkdirSync(source, { recursive: true });
    expect(() => stageIntoCache(source, "zip", root)).toThrow(/zip/);
    const file = path.join(root, "source", "notes.txt");
    writeFileSync(file, "x");
    expect(() => stageIntoCache(file, "directory", root)).toThrow(/目录/);
  });

  it("非 zip 后缀与不存在的选件拒", () => {
    const file = path.join(root, "source", "capability.tar.gz");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "x");
    expect(() => stageIntoCache(file, "zip", root)).toThrow(/zip/);
    expect(() => stageIntoCache(path.join(root, "missing.zip"), "zip", root)).toThrow();
    expect(() => stageIntoCache(path.join(root, "missing-dir"), "directory", root)).toThrow();
  });

  it("包含数据根的源目录拒（复制会把自己写进自己）", () => {
    // 数据根位于所选目录内部时，递归复制会把 cache/import-staging 自身再拷入
    expect(() => stageIntoCache(path.dirname(root), "directory", root)).toThrow();
  });
});

describe("能力导入 IPC（仅本地 zip/目录暂存）", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uwork-import-ipc-"));
    process.env.UWORK_DATA_ROOT = root;
    mocks.handlers.clear();
    mocks.kernelTicketJson.mockReset();
    mocks.kernelTicketJson.mockResolvedValue({ status: 200, body: {} });
    registerCapabilitiesIpc();
  });

  afterEach(() => {
    delete process.env.UWORK_DATA_ROOT;
    rmSync(root, { recursive: true, force: true });
  });

  it("网络来源 IPC 已移除，仅残留本地导入与预览通道", () => {
    expect(mocks.handlers.has("capabilities:importPreviewSource")).toBe(false);
    expect(mocks.handlers.has("capabilities:importPreview")).toBe(true);
    expect(mocks.handlers.has("capabilities:import")).toBe(true);
  });

  it("导入落盘：暂存内路径走 custom confirmed import，暂存外路径拒", async () => {
    const stagedDir = path.join(root, "cache", "import-staging", "aa");
    mkdirSync(stagedDir, { recursive: true });
    const staged = path.join(stagedDir, "demo.zip");
    writeFileSync(staged, "zip-bytes");

    const outside = await invokeHandler("capabilities:import", {
      archive_path: path.join(root, "evil.zip"), kind: "plugin",
    });
    expect(outside.status).toBe(422);
    expect(mocks.kernelTicketJson).not.toHaveBeenCalled();

    const imported = await invokeHandler("capabilities:import", {
      archive_path: staged, kind: "plugin", display_name: "演示插件",
    });
    expect(imported.status).toBe(200);
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      "/v1/capabilities/custom",
      {
        kind: "plugin",
        payload: { archive_path: staged, display_name: "演示插件" },
        origin: "custom",
        confirmed: true,
        method: "import",
      },
      { "x-uwork-cloud-token": "bearer-token" },
    );
  });
});
