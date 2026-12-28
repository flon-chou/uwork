// 能力导入·传输暂存（泳道 F；C1 主进程仅暂存零解析）：zip/目录均复制入
// 数据根 cache/import-staging/（内核预览端点的 cache/ 白名单语义），越界源拒。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
  app: { getPath: vi.fn(() => "/tmp") },
  BrowserWindow: { fromWebContents: vi.fn() },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer-token",
  authedJsonDirect: vi.fn(),
  kernelTicketJson: vi.fn(async () => ({ status: 200, body: {} })),
}));

import { stageIntoCache, stageWorkspaceIntoCache, stagedImportPath } from "../capabilities";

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
describe("工作空间草稿暂存与暂存路径白名单（S4 导入桥）", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uwork-draft-import-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const insideCacheStaging = (staged: string): boolean => {
    const staging = `${path.join(path.resolve(root), "cache", "import-staging")}${path.sep}`;
    return path.resolve(staged).startsWith(staging);
  };

  it("工作空间草稿目录复制入 cache/import-staging 且落点命中 cache 白名单", () => {
    const draft = path.join(root, "workspace", "legal-assistant");
    mkdirSync(path.join(draft, "skills", "review"), { recursive: true });
    writeFileSync(path.join(draft, "plugin.json"), "{\"name\":\"legal-assistant\"}");
    writeFileSync(path.join(draft, "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: demo\n---\n正文\n");

    const staged = stageWorkspaceIntoCache(draft, root);
    expect(insideCacheStaging(staged)).toBe(true);
    expect(readFileSync(path.join(staged, "plugin.json"), "utf8")).toContain("legal-assistant");
    expect(readFileSync(path.join(staged, "skills", "review", "SKILL.md"), "utf8"))
      .toContain("name: review");
    // 源草稿原样保留
    expect(readFileSync(path.join(draft, "plugin.json"), "utf8")).toContain("legal-assistant");
  });

  it("非目录、缺失路径与包含数据根的源目录拒", () => {
    const file = path.join(root, "workspace", "plugin.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{}");
    expect(() => stageWorkspaceIntoCache(file, root)).toThrow(/草稿目录/);
    expect(() => stageWorkspaceIntoCache(path.join(root, "missing"), root)).toThrow();
    expect(() => stageWorkspaceIntoCache(path.dirname(root), root)).toThrow();
  });

  it("暂存路径白名单：仅接受 cache/import-staging 内路径", () => {
    const staged = path.join(root, "cache", "import-staging", "tok", "legal-assistant");
    expect(stagedImportPath(staged, root)).toBe(path.resolve(staged));
    expect(() => stagedImportPath("", root)).toThrow();
    expect(() => stagedImportPath(path.join(root, "capabilities", "skills"), root)).toThrow();
    expect(() => stagedImportPath(path.join(path.dirname(root), "evil"), root)).toThrow();
    expect(() => stagedImportPath(path.join(root, "cache", "import-staging-evil"), root)).toThrow();
  });
});
