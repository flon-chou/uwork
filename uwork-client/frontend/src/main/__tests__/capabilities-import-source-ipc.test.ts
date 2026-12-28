// 导入来源 IPC 链路（§3.20.5）：git 浅克隆入 cache/import-staging → 内核预览 →
// custom confirmed 导入（unconfirmed 不经此面；来源非法 422）。

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  accountId: "account-a" as string | null,
  kernelTicketJson: vi.fn(),
  resolveAttachmentPath: vi.fn(),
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
  activeAccountId: () => mocks.accountId,
  currentBearerToken: async () => "bearer-token",
  authedJsonDirect: vi.fn(),
  kernelTicketJson: mocks.kernelTicketJson,
}));
vi.mock("../notifications", () => ({
  deliverBackgroundEvent: vi.fn(),
}));
vi.mock("../attachments", () => ({
  resolveAttachmentPath: mocks.resolveAttachmentPath,
}));

import { registerCapabilitiesIpc } from "../capabilities";
import { occupiedSnapshot, releasePath } from "../local-data";

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function makeRepo(dir: string): string {
  mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(
    path.join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "demo", displayName: "演示插件" }),
  );
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@example.com", ...args], {
      cwd: dir, stdio: "ignore",
    });
  };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  return pathToFileURL(dir).href;
}

describe("capabilities:importPreviewSource（S3 来源扩展）", () => {
  let root = "";
  let gitUrl = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uwork-source-ipc-"));
    process.env.UWORK_DATA_ROOT = root;
    gitUrl = makeRepo(path.join(root, "repo-src"));
    mocks.accountId = "account-a";
    mocks.handlers.clear();
    mocks.kernelTicketJson.mockReset();
    mocks.resolveAttachmentPath.mockReset();
    mocks.kernelTicketJson.mockImplementation(async (url: string) => {
      if (url === "/v1/capabilities/import/preview") {
        return {
          status: 200,
          body: {
            kind: "plugin",
            display_name: "演示插件",
            entries: ["plugin.json"],
            authorization: [],
            dialect: "claude-code",
            skipped: ["hooks"],
          },
        };
      }
      return { status: 200, body: { capability_id: "pluginaaaaa2", kind: "plugin", version: "1.0.0" } };
    });
    registerCapabilitiesIpc();
  });

  afterEach(() => {
    for (const occupied of occupiedSnapshot()) {
      if (occludedGuard(occupied, root)) releasePath(occupied);
    }
    delete process.env.UWORK_DATA_ROOT;
    rmSync(root, { recursive: true, force: true });
  });

  it("git 来源暂存入 cache/import-staging → 内核预览 → custom confirmed 导入", async () => {
    const preview = await invoke("capabilities:importPreviewSource", {
      source_type: "git", url: gitUrl,
    });
    expect(preview.status).toBe(200);
    const body = preview.body as Record<string, unknown>;
    const archivePath = body.archive_path as string;
    expect(path.resolve(archivePath).startsWith(
      `${path.join(path.resolve(root), "cache", "import-staging")}${path.sep}`)).toBe(true);
    expect(body.dialect).toBe("claude-code");
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      "/v1/capabilities/import/preview", { archive_path: archivePath });

    const imported = await invoke("capabilities:import", {
      archive_path: archivePath, kind: "plugin", display_name: "演示插件",
    });
    expect(imported.status).toBe(200);
    expect(mocks.kernelTicketJson).toHaveBeenLastCalledWith(
      "/v1/capabilities/custom",
      {
        kind: "plugin",
        payload: { archive_path: archivePath, display_name: "演示插件" },
        origin: "custom",
        confirmed: true,
        method: "import",
      },
      { "x-uwork-cloud-token": "bearer-token" },
    );
    expect(occupiedSnapshot()).not.toContain(path.resolve(path.dirname(archivePath)));
  });

  it("工作空间草稿暂存→深链路径预览白名单（S4 导入桥）", async () => {
    const draft = path.join(root, "workspace", "legal-assistant");
    mkdirSync(path.join(draft, "skills", "review"), { recursive: true });
    writeFileSync(path.join(draft, "plugin.json"),
      JSON.stringify({ $schema: "s", name: "legal-assistant" }));
    writeFileSync(path.join(draft, "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: demo\n---\n正文");
    mocks.resolveAttachmentPath.mockResolvedValue({ kind: "ok", exactPath: draft });
    mocks.kernelTicketJson.mockImplementation(async (url: string) => {
      if (url === "/v1/capabilities/import/preview") {
        return {
          status: 200,
          body: { kind: "plugin", display_name: "法务助手", entries: ["plugin.json"],
            authorization: [], archive_path: "ignored" },
        };
      }
      return { status: 200, body: {} };
    });

    const staged = await invoke("capabilities:stageDraft", "att-draft");
    expect(staged.status).toBe(200);
    const archivePath = (staged.body as Record<string, unknown>).archive_path as string;
    expect(path.resolve(archivePath).startsWith(
      `${path.join(path.resolve(root), "cache", "import-staging")}${path.sep}`)).toBe(true);
    expect(mocks.resolveAttachmentPath).toHaveBeenCalledWith("att-draft");
    const preview = await invoke("capabilities:importPreviewPath", archivePath);
    expect(preview.status).toBe(200);
    expect((preview.body as Record<string, unknown>).archive_path).toBe(path.resolve(archivePath));
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      "/v1/capabilities/import/preview", { archive_path: path.resolve(archivePath) });

    // 白名单外路径拒（任意路径读防护）
    const outside = await invoke("capabilities:importPreviewPath", path.join(root, "evil"));
    expect(outside.status).toBe(422);

    // 附件解析失败按原错误透传
    mocks.resolveAttachmentPath.mockResolvedValue({
      kind: "result", result: { status: 403, body: { detail: "附件被拒绝" } },
    });
    const denied = await invoke("capabilities:stageDraft", "att-denied");
    expect(denied.status).toBe(403);
  });

  it("未登录 401 与非法来源 422", async () => {
    mocks.accountId = null;
    const unauth = await invoke("capabilities:importPreviewSource", {
      source_type: "git", url: gitUrl,
    });
    expect(unauth.status).toBe(401);
    mocks.accountId = "account-a";
    const invalid = await invoke("capabilities:importPreviewSource", { source_type: "bogus" });
    expect(invalid.status).toBe(422);
  });
});

function occludedGuard(occupied: string, root: string): boolean {
  return occupied.startsWith(path.resolve(root));
}
