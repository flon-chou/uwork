// 导入来源扩展（§3.20.5）：URL 流式下载 / git 浅克隆 / marketplace.json source 子集
// 均暂存入 cache/import-staging/<token>/（内核 cache/ 白名单）；主进程零插件清单解析。

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { occupiedSnapshot, releasePath } from "../local-data";
import {
  parseMarketplaceManifest,
  selectMarketplacePlugin,
  stageGitImport,
  stageMarketplaceImport,
  stageUrlImport,
  stageImportSourceRequest,
} from "../capability-import-sources";

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@example.com", ...args], {
    cwd,
    stdio: "ignore",
  });
}

function makeLocalRepo(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(dir, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  return pathToFileURL(dir).href;
}

describe("导入来源扩展（git/URL/marketplace.json）", () => {
  let root = "";

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "uwork-source-"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const occupied of occupiedSnapshot()) {
      if (occupied !== path.resolve(path.dirname(root))) releasePath(occupied);
    }
    rmSync(root, { recursive: true, force: true });
  });

  const insideImportStaging = (staged: string): boolean => {
    const staging = `${path.join(path.resolve(root), "cache", "import-staging")}${path.sep}`;
    return path.resolve(staged).startsWith(staging);
  };

  it("URL 来源流式下载入 cache/import-staging 并保留字节", async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes, { status: 200 })));
    const staged = await stageUrlImport("https://example.com/pkg/demo.zip", root);
    expect(insideImportStaging(staged)).toBe(true);
    expect(path.basename(staged)).toBe("demo.zip");
    expect(readFileSync(staged).equals(Buffer.from(bytes))).toBe(true);
    expect(occupiedSnapshot()).toContain(path.resolve(path.dirname(staged)));
    releasePath(path.dirname(staged));
  });

  it("URL 来源下载失败与非法地址拒", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("missing", { status: 404 })));
    await expect(stageUrlImport("https://example.com/missing.zip", root))
      .rejects.toThrow(/下载失败/);
    await expect(stageUrlImport("ftp://example.com/demo.zip", root)).rejects.toThrow(/http/);
  });

  it("git 来源浅克隆本地仓库并排除 .git 后暂存", async () => {
    const repoDir = path.join(root, "repos", "demo-repo");
    const url = makeLocalRepo(repoDir, {
      ".claude-plugin/plugin.json": JSON.stringify({ name: "demo" }),
      "skills/greet/SKILL.md": "---\nname: greet\ndescription: hi\n---\nbody\n",
    });
    const staged = await stageGitImport({ url }, root);
    expect(insideImportStaging(staged)).toBe(true);
    expect(readFileSync(path.join(staged, ".claude-plugin", "plugin.json"), "utf8"))
      .toContain("demo");
    expect(existsSync(path.join(staged, ".git"))).toBe(false);
    releasePath(path.dirname(staged));
  });

  it("git 来源按子目录取插件并拒绝非法地址与越界子目录", async () => {
    const repoDir = path.join(root, "repos", "mono");
    const url = makeLocalRepo(repoDir, {
      "plugins/alpha/.claude-plugin/plugin.json": JSON.stringify({ name: "alpha" }),
      "plugins/alpha/skills/a/SKILL.md": "---\nname: a\ndescription: a\n---\n",
    });
    const staged = await stageGitImport({ url, subdir: "plugins/alpha" }, root);
    expect(insideImportStaging(staged)).toBe(true);
    expect(readFileSync(path.join(staged, ".claude-plugin", "plugin.json"), "utf8"))
      .toContain("alpha");
    releasePath(path.dirname(staged));

    await expect(stageGitImport({ url: "not-a-url" }, root)).rejects.toThrow(/Git 地址/);
    await expect(stageGitImport({ url: "--upload-pack=evil" }, root)).rejects.toThrow(/Git 地址/);
    await expect(stageGitImport({ url, subdir: "../escape" }, root)).rejects.toThrow(/子目录/);
  });

  it("marketplace.json 解析 source 实用子集并披露跳过其余类型", () => {
    const catalog = parseMarketplaceManifest({
      name: "demo-market",
      owner: { name: "demo" },
      plugins: [
        { name: "rel", source: "./plugins/rel" },
        { name: "gh", source: { source: "github", repo: "org/repo", ref: "v1" } },
        { name: "url", source: { source: "url", url: "https://git.example.com/x.git" } },
        {
          name: "sub",
          source: { source: "git-subdir", url: "org/repo", path: "tools/plugin", ref: "main" },
        },
        {
          name: "arc",
          source: { source: "archive", url: "https://example.com/a.zip", sha256: "a".repeat(64) },
        },
        { name: "npmp", source: { source: "npm", package: "demo-pkg" } },
        { name: "cmd", source: { source: "command", command: "demo" } },
        { name: "badrel", source: "plugins/no-dot-slash" },
      ],
    });
    expect(catalog.plugins.map((item) => item.name)).toEqual(["rel", "gh", "url", "sub", "arc"]);
    expect(catalog.plugins.map((item) => item.source.kind)).toEqual([
      "relative", "github", "git-url", "git-subdir", "archive",
    ]);
    expect(catalog.skipped.map((item) => `${item.name}:${item.type}`)).toEqual([
      "npmp:npm", "cmd:command", "badrel:relative",
    ]);
    expect(selectMarketplacePlugin(catalog, "sub").source).toEqual({
      kind: "git-subdir", url: "org/repo", path: "tools/plugin", ref: "main",
    });
    expect(() => selectMarketplacePlugin(catalog, null)).toThrow(/多个插件/);
    expect(() => selectMarketplacePlugin(catalog, "npmp")).toThrow(/来源不支持/);
    expect(() => selectMarketplacePlugin(catalog, "missing")).toThrow(/未找到/);
  });

  it("marketplace 本地清单相对路径来源复制入 cache（单支持插件自动选中并披露跳过）", async () => {
    const marketRoot = path.join(root, "market");
    const manifestPath = path.join(marketRoot, ".claude-plugin", "marketplace.json");
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({
      name: "demo-market",
      owner: { name: "demo" },
      plugins: [
        { name: "alpha", source: "./plugins/alpha" },
        { name: "npmp", source: { source: "npm", package: "demo-pkg" } },
      ],
    }));
    mkdirSync(path.join(marketRoot, "plugins", "alpha", ".claude-plugin"), { recursive: true });
    writeFileSync(
      path.join(marketRoot, "plugins", "alpha", ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "alpha" }),
    );
    const result = await stageMarketplaceImport({ manifest: manifestPath }, root);
    expect(insideImportStaging(result.path)).toBe(true);
    expect(result.pluginName).toBe("alpha");
    expect(result.skipped).toEqual(["npmp:npm"]);
    expect(readFileSync(path.join(result.path, ".claude-plugin", "plugin.json"), "utf8"))
      .toContain("alpha");
    releasePath(path.dirname(result.path));
  });

  it("marketplace archive 来源校验 https 与 sha256 摘要", async () => {
    const archiveBytes = Buffer.from("zip-bytes-demo");
    const digest = createHash("sha256").update(archiveBytes).digest("hex");
    const manifestPath = path.join(root, "market", "marketplace.json");
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    const writeManifest = (sha256: string): void => {
      writeFileSync(manifestPath, JSON.stringify({
        name: "demo-market",
        owner: { name: "demo" },
        plugins: [{
          name: "arc",
          source: { source: "archive", url: "https://example.com/arc.zip", sha256 },
        }],
      }));
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(archiveBytes, { status: 200 })));
    writeManifest(digest);
    const ok = await stageMarketplaceImport({ manifest: manifestPath }, root);
    expect(insideImportStaging(ok.path)).toBe(true);
    expect(readFileSync(ok.path).equals(archiveBytes)).toBe(true);
    releasePath(path.dirname(ok.path));

    writeManifest("0".repeat(64));
    await expect(stageMarketplaceImport({ manifest: manifestPath }, root))
      .rejects.toThrow(/摘要/);
  });

  it("marketplace git-subdir 来源经本机 git 浅克隆取子目录", async () => {
    const repoDir = path.join(root, "repos", "mono2");
    const url = makeLocalRepo(repoDir, {
      "tools/beta/.claude-plugin/plugin.json": JSON.stringify({ name: "beta" }),
    });
    const manifestPath = path.join(root, "market2", "marketplace.json");
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(manifestPath, JSON.stringify({
      name: "demo-market",
      owner: { name: "demo" },
      plugins: [{
        name: "beta",
        source: { source: "git-subdir", url, path: "tools/beta" },
      }],
    }));
    const result = await stageMarketplaceImport({ manifest: manifestPath, plugin: "beta" }, root);
    expect(insideImportStaging(result.path)).toBe(true);
    expect(readFileSync(path.join(result.path, ".claude-plugin", "plugin.json"), "utf8"))
      .toContain("beta");
    releasePath(path.dirname(result.path));
  });

  it("stageImportSourceRequest 校验来源类型并分发", async () => {
    const bytes = Buffer.from("zip");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes, { status: 200 })));
    const staged = await stageImportSourceRequest(
      { source_type: "url", url: "https://example.com/x.zip" }, root);
    expect(insideImportStaging(staged.path)).toBe(true);
    expect(staged.skipped).toEqual([]);
    releasePath(path.dirname(staged.path));
    await expect(stageImportSourceRequest({ source_type: "bogus" }, root))
      .rejects.toThrow(/来源类型非法/);
  });
});
