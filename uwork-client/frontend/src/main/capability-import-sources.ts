/**
 * 导入来源扩展（§3.20.5；S3）：git / URL / marketplace.json → cache/import-staging/<token>/。
 *
 * 主进程只做来源解析与搬运（C1：不解析插件清单、不做方言归一化，解析单源在内核）；
 * git 来源用本机 `git clone --depth 1` 浅克隆后拷贝子树并排除 .git；URL/archive 流式
 * 下载（大小上限 512MB）；marketplace.json 解析 plugin source 实用子集（相对路径 /
 * github / url / git-subdir / archive），其余类型（npm/command 等）披露跳过并拒装。
 * 产物一律先入 cache/（内核白名单），再走 import/preview → custom confirmed。
 */

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

import { releasePath, reservePath } from "./local-data";

const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_MARKETPLACE_BYTES = 2 * 1024 * 1024;
const GIT_CLONE_TIMEOUT_MS = 120_000;
const execFileAsync = promisify(execFile);

export type PluginSource =
  | { kind: "relative"; path: string }
  | { kind: "github"; repo: string; ref?: string; sha?: string }
  | { kind: "git-url"; url: string; ref?: string; sha?: string }
  | { kind: "git-subdir"; url: string; path: string; ref?: string; sha?: string }
  | { kind: "archive"; url: string; sha256?: string };

export interface MarketplacePluginEntry {
  name: string;
  source: PluginSource;
}

export interface MarketplaceSkipped {
  name: string;
  type: string;
  reason: string;
}

export interface MarketplaceCatalog {
  plugins: MarketplacePluginEntry[];
  skipped: MarketplaceSkipped[];
}

export interface StagedImportSource {
  path: string;
  skipped: string[];
}

export interface MarketplaceStageResult {
  path: string;
  pluginName: string;
  skipped: string[];
}

function safeFileName(name: string, fallback: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned === "" ? fallback : cleaned.slice(0, 80);
}

function prepareTokenDir(root: string): { tokenDir: string; cacheRoot: string } {
  const cacheRoot = path.join(path.resolve(root), "cache");
  const tokenDir = path.join(
    cacheRoot, "import-staging", randomBytes(6).toString("hex"),
  );
  const relative = path.relative(path.resolve(cacheRoot), tokenDir);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("暂存落点越出数据根 cache/");
  }
  reservePath(tokenDir);
  mkdirSync(tokenDir, { recursive: true });
  return { tokenDir, cacheRoot };
}

async function withStagedToken<T>(root: string, task: (tokenDir: string) => Promise<T>): Promise<T> {
  const { tokenDir } = prepareTokenDir(root);
  try {
    return await task(tokenDir);
  } catch (error) {
    rmSync(tokenDir, { recursive: true, force: true });
    releasePath(tokenDir);
    throw error;
  }
}

function parseHttpUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("地址非法，请输入 http(s) 链接");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("仅支持 http/https 链接");
  }
  return url;
}

function validateGitUrl(raw: string): string {
  const url = raw.trim();
  if (url === "" || url.length > 2048 || /[\s\u0000-\u001f]/.test(url) || url.startsWith("-")) {
    throw new Error("Git 地址非法");
  }
  if (!/^(https?:\/\/|ssh:\/\/|file:\/\/|git@[^:]+:)/.test(url)) {
    throw new Error("Git 地址须为 https/ssh/file 链接或 git@ 形式");
  }
  return url;
}

function validateRef(raw: string): string {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(raw) || raw.startsWith("-") || raw.includes("..")) {
    throw new Error("分支或标签非法");
  }
  return raw;
}

function validateSha(raw: string): string {
  if (!/^[0-9a-fA-F]{40}$/.test(raw)) throw new Error("提交摘要非法");
  return raw;
}

function resolveContained(parent: string, raw: string, message: string): string {
  let rel = raw.trim();
  if (rel === "" || rel.includes("\\") || path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
    throw new Error(message);
  }
  if (rel === "." || rel === "./") return path.resolve(parent);
  if (rel.startsWith("./")) rel = rel.slice(2);
  const parts = rel.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(message);
  }
  const target = path.resolve(parent, ...parts);
  const relative = path.relative(path.resolve(parent), target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(message);
  }
  return target;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

async function downloadToFile(
  url: URL,
  target: string,
  expectedSha256?: string,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url.href, { redirect: "follow" });
  } catch {
    throw new Error("下载失败，请检查地址与网络后重试");
  }
  if (!response.ok || response.body === null) {
    throw new Error(`下载失败（HTTP ${response.status}），请稍后重试`);
  }
  let total = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.byteLength;
      if (total > MAX_DOWNLOAD_BYTES) {
        callback(new Error("下载文件超过大小上限"));
        return;
      }
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
    limiter,
    createWriteStream(target),
  );
  if (expectedSha256 !== undefined) {
    const actual = await sha256File(target);
    if (actual !== expectedSha256.toLowerCase()) {
      throw new Error("压缩包摘要与声明不符");
    }
  }
}

async function fetchText(url: URL, maxBytes: number): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url.href, { redirect: "follow" });
  } catch {
    throw new Error("下载失败，请检查地址与网络后重试");
  }
  if (!response.ok || response.body === null) {
    throw new Error(`下载失败（HTTP ${response.status}），请稍后重试`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("文件超过大小上限");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function repoDisplayName(repoUrl: string): string {
  try {
    const parsed = new URL(repoUrl);
    const base = path.posix.basename(parsed.pathname).replace(/\.git$/i, "");
    return safeFileName(base, "plugin");
  } catch {
    return "plugin";
  }
}

async function runGit(args: string[]): Promise<void> {
  try {
    await execFileAsync("git", args, {
      timeout: GIT_CLONE_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      throw new Error("本机未安装 git，无法从 Git 仓库导入");
    }
    throw new Error("Git 仓库拉取失败，请检查地址、分支与网络后重试");
  }
}

interface CloneRequest {
  repoUrl: string;
  ref?: string;
  sha?: string;
  subdir?: string;
  name: string;
}

async function cloneIntoStaging(tokenDir: string, request: CloneRequest): Promise<string> {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "uwork-git-"));
  const cloneDir = path.join(tempRoot, "repo");
  try {
    const args = ["clone", "--depth", "1", "--no-tags"];
    if (request.ref !== undefined) args.push(`--branch=${validateRef(request.ref)}`);
    args.push("--", request.repoUrl, cloneDir);
    await runGit(args);
    if (request.sha !== undefined) {
      await runGit(["-C", cloneDir, "checkout", "--quiet", validateSha(request.sha)]);
    }
    const sourceDir = request.subdir !== undefined
      ? resolveContained(cloneDir, request.subdir, "插件子目录非法")
      : cloneDir;
    const info = statSync(sourceDir, { throwIfNoEntry: false });
    if (info === undefined || !info.isDirectory()) {
      throw new Error(`仓库内未找到插件目录：${request.subdir ?? "."}`);
    }
    const staged = path.join(tokenDir, safeFileName(request.name, "plugin"));
    cpSync(sourceDir, staged, {
      recursive: true,
      filter: (src) => path.basename(src) !== ".git",
    });
    return staged;
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

// —— 顶层来源（git / URL） ——

export interface GitImportInput {
  url: string;
  ref?: string;
  subdir?: string;
}

export async function stageGitImport(input: GitImportInput, root: string): Promise<string> {
  const repoUrl = validateGitUrl(input.url);
  const subdir = input.subdir !== undefined && input.subdir.trim() !== ""
    ? input.subdir.trim()
    : undefined;
  if (subdir !== undefined) resolveContained("/repo", subdir, "插件子目录非法");
  const ref = input.ref !== undefined && input.ref.trim() !== ""
    ? validateRef(input.ref.trim())
    : undefined;
  return withStagedToken(root, async (tokenDir) => {
    const staged = await cloneIntoStaging(tokenDir, {
      repoUrl,
      ...(ref !== undefined ? { ref } : {}),
      ...(subdir !== undefined ? { subdir } : {}),
      name: repoDisplayName(repoUrl),
    });
    return staged;
  });
}

export async function stageUrlImport(rawUrl: string, root: string): Promise<string> {
  const url = parseHttpUrl(rawUrl.trim());
  return withStagedToken(root, async (tokenDir) => {
    const base = safeFileName(path.posix.basename(url.pathname), "plugin");
    const fileName = base.toLowerCase().endsWith(".zip") ? base : `${base}.zip`;
    const target = path.join(tokenDir, fileName);
    await downloadToFile(url, target);
    return target;
  });
}

// —— marketplace.json 解析与来源暂存 ——

function parseRefField(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" || value === "" || value.startsWith("-")
    || value.includes("..") || !/^[A-Za-z0-9._/-]{1,200}$/.test(value)
  ) {
    return null;
  }
  return value;
}

function parseShaField(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !/^[0-9a-fA-F]{40}$/.test(value)) return null;
  return value;
}

function normalizeRelativePluginSource(raw: string, pluginRoot?: string): string | null {
  let candidate = raw.trim();
  if (candidate === "." || candidate === "./") return ".";
  if (candidate.startsWith("./")) {
    candidate = candidate.slice(2);
  } else if (
    pluginRoot !== undefined && candidate !== "" && !candidate.includes("/")
    && !candidate.includes("\\") && candidate !== ".."
  ) {
    let rootRel = pluginRoot.trim();
    if (rootRel.startsWith("./")) rootRel = rootRel.slice(2);
    candidate = `${rootRel}/${candidate}`;
  } else {
    return null;
  }
  const parts = candidate.split("/");
  if (parts.length === 0 || parts.some((part) => part === "" || part === "." || part === "..")) {
    return null;
  }
  return parts.join("/");
}

interface SourceParseResult {
  source?: PluginSource;
  type: string;
  reason?: string;
}

function parsePluginSource(raw: unknown, pluginRoot?: string): SourceParseResult {
  if (typeof raw === "string") {
    const normalized = normalizeRelativePluginSource(raw, pluginRoot);
    if (normalized === null) return { type: "relative", reason: "相对路径非法（须以 ./ 开头）" };
    return { source: { kind: "relative", path: normalized }, type: "relative" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { type: "unknown", reason: "source 须为字符串或对象" };
  }
  const obj = raw as Record<string, unknown>;
  const type = typeof obj.source === "string" ? obj.source : "unknown";
  const ref = parseRefField(obj.ref);
  const sha = parseShaField(obj.sha);
  if (type === "github") {
    const repo = obj.repo;
    if (typeof repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      return { type, reason: "github.repo 非法" };
    }
    if (ref === null) return { type, reason: "github.ref 非法" };
    if (sha === null) return { type, reason: "github.sha 非法" };
    return {
      source: {
        kind: "github", repo,
        ...(ref !== undefined ? { ref } : {}),
        ...(sha !== undefined ? { sha } : {}),
      },
      type,
    };
  }
  if (type === "url") {
    if (typeof obj.url !== "string" || obj.url.trim() === "") {
      return { type, reason: "url.url 缺失" };
    }
    if (ref === null) return { type, reason: "url.ref 非法" };
    if (sha === null) return { type, reason: "url.sha 非法" };
    return {
      source: {
        kind: "git-url", url: obj.url,
        ...(ref !== undefined ? { ref } : {}),
        ...(sha !== undefined ? { sha } : {}),
      },
      type,
    };
  }
  if (type === "git-subdir") {
    if (typeof obj.url !== "string" || obj.url.trim() === ""
      || typeof obj.path !== "string" || obj.path.trim() === "") {
      return { type, reason: "git-subdir 缺 url/path" };
    }
    if (ref === null) return { type, reason: "git-subdir.ref 非法" };
    if (sha === null) return { type, reason: "git-subdir.sha 非法" };
    return {
      source: {
        kind: "git-subdir", url: obj.url, path: obj.path,
        ...(ref !== undefined ? { ref } : {}),
        ...(sha !== undefined ? { sha } : {}),
      },
      type,
    };
  }
  if (type === "archive") {
    if (typeof obj.url !== "string" || obj.url.trim() === "") {
      return { type, reason: "archive.url 缺失" };
    }
    const sha256 = obj.sha256;
    if (sha256 !== undefined && (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256))) {
      return { type, reason: "archive.sha256 非法" };
    }
    return {
      source: {
        kind: "archive", url: obj.url,
        ...(typeof sha256 === "string" ? { sha256 } : {}),
      },
      type,
    };
  }
  return { type, reason: "不支持的来源类型" };
}

export function parseMarketplaceManifest(raw: unknown): MarketplaceCatalog {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("marketplace.json 须为对象");
  }
  const root = raw as Record<string, unknown>;
  if (!Array.isArray(root.plugins)) throw new Error("marketplace.json 缺 plugins 数组");
  const metadata = root.metadata;
  const pluginRootRaw = typeof metadata === "object" && metadata !== null && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>).pluginRoot
    : undefined;
  const pluginRoot = typeof pluginRootRaw === "string" && pluginRootRaw.trim() !== ""
    ? pluginRootRaw
    : undefined;
  const plugins: MarketplacePluginEntry[] = [];
  const skipped: MarketplaceSkipped[] = [];
  const seen = new Set<string>();
  for (const item of root.plugins) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      skipped.push({ name: "?", type: "unknown", reason: "插件项须为对象" });
      continue;
    }
    const entry = item as Record<string, unknown>;
    const name = typeof entry.name === "string" && entry.name.trim() !== ""
      ? entry.name.trim()
      : null;
    if (name === null) {
      skipped.push({ name: "?", type: "unknown", reason: "插件项缺 name" });
      continue;
    }
    if (seen.has(name)) {
      skipped.push({ name, type: "duplicate", reason: "插件名重复" });
      continue;
    }
    seen.add(name);
    const parsed = parsePluginSource(entry.source, pluginRoot);
    if (parsed.source === undefined) {
      skipped.push({ name, type: parsed.type, reason: parsed.reason ?? "来源不支持" });
      continue;
    }
    plugins.push({ name, source: parsed.source });
  }
  return { plugins, skipped };
}

export function selectMarketplacePlugin(
  catalog: MarketplaceCatalog,
  pluginName: string | null,
): MarketplacePluginEntry {
  if (pluginName !== null && pluginName.trim() !== "") {
    const target = pluginName.trim();
    const found = catalog.plugins.find((item) => item.name === target);
    if (found !== undefined) return found;
    const skipped = catalog.skipped.find((item) => item.name === target);
    if (skipped !== undefined) {
      throw new Error(`插件「${skipped.name}」来源不支持（${skipped.type}），已跳过`);
    }
    throw new Error(`插件市场中未找到插件：${target}`);
  }
  const only = catalog.plugins[0];
  if (catalog.plugins.length === 1 && only !== undefined) return only;
  if (catalog.plugins.length === 0) {
    const note = catalog.skipped.length > 0
      ? `（不支持：${catalog.skipped.map((item) => `${item.name}:${item.type}`).join("、")}）`
      : "";
    throw new Error(`插件市场没有可导入的插件${note}`);
  }
  throw new Error(
    `插件市场包含多个插件，请指定插件名称：${catalog.plugins.map((item) => item.name).join("、")}`,
  );
}

function marketplaceRootOf(manifestPath: string): string {
  const dir = path.dirname(path.resolve(manifestPath));
  return path.basename(dir) === ".claude-plugin" ? path.dirname(dir) : dir;
}

function resolveGitSubdirUrl(raw: string): string {
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)) {
    return `https://github.com/${raw}.git`;
  }
  return validateGitUrl(raw);
}

function assertArchiveUrl(raw: string): URL {
  const url = parseHttpUrl(raw.trim());
  if (url.protocol !== "https:") throw new Error("archive 来源须使用 https 链接");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" || host.endsWith(".localhost")
    || host === "::1" || host === "0:0:0:0:0:0:0:1"
    || host.startsWith("127.") || host.startsWith("169.254.")
    || host === "metadata.google.internal"
  ) {
    throw new Error("archive 来源不支持本机或链路本地地址");
  }
  return url;
}

interface StageContext {
  pluginName: string;
  localManifestPath?: string;
}

async function stageSourceIntoToken(
  tokenDir: string,
  source: PluginSource,
  context: StageContext,
): Promise<string> {
  const name = safeFileName(context.pluginName, "plugin");
  if (source.kind === "relative") {
    if (context.localManifestPath === undefined) {
      throw new Error("相对路径来源需要本地 marketplace.json 文件（远程清单无法解析相对路径）");
    }
    const rootDir = marketplaceRootOf(context.localManifestPath);
    const sourceDir = resolveContained(rootDir, source.path, "相对路径非法");
    const info = statSync(sourceDir, { throwIfNoEntry: false });
    if (info === undefined || !info.isDirectory()) {
      throw new Error(`相对路径插件目录不存在：${source.path}`);
    }
    const staged = path.join(tokenDir, name);
    cpSync(sourceDir, staged, {
      recursive: true,
      filter: (src) => path.basename(src) !== ".git",
    });
    return staged;
  }
  if (source.kind === "github") {
    return cloneIntoStaging(tokenDir, {
      repoUrl: `https://github.com/${source.repo}.git`,
      ...(source.ref !== undefined ? { ref: source.ref } : {}),
      ...(source.sha !== undefined ? { sha: source.sha } : {}),
      name,
    });
  }
  if (source.kind === "git-url") {
    return cloneIntoStaging(tokenDir, {
      repoUrl: validateGitUrl(source.url),
      ...(source.ref !== undefined ? { ref: source.ref } : {}),
      ...(source.sha !== undefined ? { sha: source.sha } : {}),
      name,
    });
  }
  if (source.kind === "git-subdir") {
    resolveContained("/repo", source.path, "插件子目录非法");
    return cloneIntoStaging(tokenDir, {
      repoUrl: resolveGitSubdirUrl(source.url),
      ...(source.ref !== undefined ? { ref: source.ref } : {}),
      ...(source.sha !== undefined ? { sha: source.sha } : {}),
      subdir: source.path,
      name,
    });
  }
  const url = assertArchiveUrl(source.url);
  const base = safeFileName(path.posix.basename(url.pathname), name);
  const fileName = base.toLowerCase().endsWith(".zip") ? base : `${base}.zip`;
  const target = path.join(tokenDir, fileName);
  await downloadToFile(url, target, source.sha256);
  return target;
}

export interface MarketplaceImportInput {
  manifest: string;
  plugin?: string;
}

export async function stageMarketplaceImport(
  input: MarketplaceImportInput,
  root: string,
): Promise<MarketplaceStageResult> {
  const location = input.manifest.trim();
  if (location === "") throw new Error("请输入 marketplace.json 地址或本地路径");
  let rawText: string;
  let localManifestPath: string | undefined;
  if (/^https?:\/\//i.test(location)) {
    rawText = await fetchText(parseHttpUrl(location), MAX_MARKETPLACE_BYTES);
  } else {
    localManifestPath = path.resolve(location);
    const info = statSync(localManifestPath, { throwIfNoEntry: false });
    if (info === undefined || !info.isFile()) throw new Error("marketplace.json 文件不存在");
    if (info.size > MAX_MARKETPLACE_BYTES) throw new Error("marketplace.json 超出大小上限");
    rawText = readFileSync(localManifestPath, "utf8");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("marketplace.json 不可解析");
  }
  const catalog = parseMarketplaceManifest(parsed);
  const entry = selectMarketplacePlugin(catalog, input.plugin ?? null);
  const skipped = catalog.skipped.map((item) => `${item.name}:${item.type}`);
  const context: StageContext = {
    pluginName: entry.name,
    ...(localManifestPath !== undefined ? { localManifestPath } : {}),
  };
  const staged = await withStagedToken(root, (tokenDir) =>
    stageSourceIntoToken(tokenDir, entry.source, context));
  return { path: staged, pluginName: entry.name, skipped };
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export async function stageImportSourceRequest(
  input: unknown,
  root: string,
): Promise<StagedImportSource> {
  const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  const type = source.source_type;
  if (type === "git") {
    if (typeof source.url !== "string" || source.url.trim() === "") {
      throw new Error("Git 地址不能为空");
    }
    const ref = optionalText(source.ref);
    const subdir = optionalText(source.subdir);
    const staged = await stageGitImport({
      url: source.url,
      ...(ref !== undefined ? { ref } : {}),
      ...(subdir !== undefined ? { subdir } : {}),
    }, root);
    return { path: staged, skipped: [] };
  }
  if (type === "url") {
    if (typeof source.url !== "string" || source.url.trim() === "") {
      throw new Error("压缩包地址不能为空");
    }
    return { path: await stageUrlImport(source.url, root), skipped: [] };
  }
  if (type === "marketplace") {
    if (typeof source.manifest !== "string" || source.manifest.trim() === "") {
      throw new Error("marketplace.json 地址不能为空");
    }
    const plugin = optionalText(source.plugin);
    const result = await stageMarketplaceImport({
      manifest: source.manifest,
      ...(plugin !== undefined ? { plugin } : {}),
    }, root);
    return { path: result.path, skipped: result.skipped };
  }
  throw new Error("导入来源类型非法");
}
