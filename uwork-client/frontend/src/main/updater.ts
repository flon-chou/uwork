/**
 * 应用内更新策略层（阶段 5 T-d08；§11.3/P-9；US-CLI-56）：检查时机（启动延迟＋
 * 每日＋手动）、发现仅提示、下载落 cache/、Ed25519 平台签名＋sha256 辅证校验
 * （2026-11-23 复审轮 M-1 落地：feed 签名对规范化串校验，防同源自证）失败拒装
 * ＋元数据级诊断事件、包 URL 限 https（显式开关放行 http/file 仅供 Fake 源测试）、
 * 二次拉取带超时、安装用户确认（确认后退出进程并拉起已验签安装器——M-2）、
 * 失败保留两份回滚位、stable 通道（MVP 唯一通道）。
 * 本文件为纯 node 逻辑（零 electron 导入，Fake 更新源可测）；electron 挂接见
 * updater-ipc.ts。真机签名/公证/更新服务链路无授权环境——按 Q-6 记阻断不冒称。
 */

import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 当前应用版本（生产形态取 app.getVersion()；策略层以常量注入测试）。 */
export const CURRENT_VERSION = "0.1.0";
/** MVP 唯一通道（P-9；§11.3 值级遗留：通道集合与灰度为阶段 6 演进位）。 */
export const UPDATE_CHANNEL = "stable";
/** 启动延迟检查（§11.3 示例 30s；不阻塞冷启动）。 */
export const STARTUP_DELAY_MS = 30_000;
/** 每日检查间隔。 */
const DAILY_MS = 24 * 3600 * 1000;
/** 失败回滚位数量（§1.7 升级行：更新器保留两份应用回滚位）。 */
export const ROLLBACK_SLOTS = 2;
/** 更新包二次拉取超时（§11.3：二次拉取带超时；测试可注入短时限）。 */
export const PACKAGE_FETCH_TIMEOUT_MS = 60_000;

/**
 * 平台公钥（§11.3 签名形态：随客户端分发的内置常量，SPKI DER 的 base64 形态）。
 * 私钥平台侧保管；此处内置的是测试密钥对之公钥（生产发布前置换正式公钥——
 * 私钥仅存在于测试工具 src/main/__tests__/updater-keys.ts）。
 */
export const PLATFORM_PUBLIC_KEY =
  "MCowBQYDK2VwAyEAqPUoD4g2GNZ0Re1pX/whAqt6dllGRirTasak/dlO+EM=";

/**
 * 显式不安全协议开关：仅 Fake 更新源/本地开发允许 http:/file: 包地址。
 * 生产不设置（缺省即 https-only）；开关不落任何持久配置，仅环境变量即时生效。
 */
export const INSECURE_URL_SWITCH = "UWORK_UPDATER_ALLOW_INSECURE_URL";

/** 通道校验：非 stable 拒绝（MVP 不提供灰度通道）。 */
export function channelOf(channel: string): string {
  if (channel !== UPDATE_CHANNEL) {
    throw new Error(`更新通道不可用（MVP 仅 stable）：${channel}`);
  }
  return channel;
}

export interface FeedEntry {
  version: string;
  channel: string;
  notes: string;
  url: string;
  sha256: string;
  /** 平台 Ed25519 签名（base64；对前五字段规范化串签名，§11.3）。 */
  signature: string;
}

/**
 * feed 规范化串（签名对象）：固定键序的 JSON 序列化——平台侧与客户端对同一串
 * 签名/验签，避免键序差异导致校验漂移。
 */
export function canonicalFeedString(
  entry: Omit<FeedEntry, "signature">,
): string {
  return JSON.stringify({
    version: entry.version,
    channel: entry.channel,
    notes: entry.notes,
    url: entry.url,
    sha256: entry.sha256,
  });
}

/** 平台签名校验（Ed25519；公钥缺省取内置常量）。任何异常按校验失败处理。 */
export function verifyFeedSignature(entry: FeedEntry, publicKeyBase64?: string): boolean {
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKeyBase64 ?? PLATFORM_PUBLIC_KEY, "base64"),
      format: "der",
      type: "spki",
    });
    return edVerify(
      null,
      Buffer.from(canonicalFeedString(entry), "utf8"),
      key,
      Buffer.from(entry.signature, "base64"),
    );
  } catch {
    return false;
  }
}

/** 包 URL 协议白名单：仅 https；显式测试开关（INSECURE_URL_SWITCH=1）放行 http/file。 */
export function isAllowedPackageUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  if (
    process.env[INSECURE_URL_SWITCH] === "1" &&
    (parsed.protocol === "http:" || parsed.protocol === "file:")
  ) {
    return true;
  }
  return false;
}

export type CheckResult =
  | { status: "available"; version: string; notes: string; channel: string }
  | { status: "up-to-date" }
  | { status: "silent-skip" };

/** 语义化版本比较（major.minor.patch）。 */
export function isNewer(current: string, candidate: string): boolean {
  const parse = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [cmaj, cmin, cpa] = parse(current);
  const [nmaj, nmin, npa] = parse(candidate);
  if (nmaj !== cmaj) return nmaj > cmaj;
  if (nmin !== cmin) return nmin > cmin;
  return npa > cpa;
}

/** 检查更新（发现仅提示，不自动下载；断网/不可达/签名不过的 feed 静默跳过）。 */
export async function checkForUpdate(feedUrl: string, currentVersion: string): Promise<CheckResult> {
  try {
    const response = await fetch(feedUrl, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { status: "silent-skip" };
    const entry = (await response.json()) as FeedEntry;
    // 平台签名先于一切展示判定：验不过的 feed 不提示（§11.3 验签口径）
    if (!verifyFeedSignature(entry)) return { status: "silent-skip" };
    if (entry.channel !== UPDATE_CHANNEL) return { status: "silent-skip" };
    if (!isNewer(currentVersion, entry.version)) return { status: "up-to-date" };
    return {
      status: "available",
      version: entry.version,
      notes: entry.notes,
      channel: entry.channel,
    };
  } catch {
    // 断网静默跳过（§11.3：不阻塞使用、不报错弹窗）
    return { status: "silent-skip" };
  }
}

/** 元数据级诊断事件（版本号＋失败原因；无包正文/无用户数据）。 */
export interface UpdateDiagnostic {
  at: string;
  version: string;
  reason: string;
}

function diagnosticsPath(cacheDir: string): string {
  return path.join(cacheDir, "updater-diagnostics.jsonl");
}

export function recordDiagnostic(cacheDir: string, diagnostic: UpdateDiagnostic): void {
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(diagnosticsPath(cacheDir), `${JSON.stringify(diagnostic)}\n`, { flag: "a" });
}

export function readDiagnostics(cacheDir: string): UpdateDiagnostic[] {
  try {
    return readFileSync(diagnosticsPath(cacheDir), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as UpdateDiagnostic);
  } catch {
    return [];
  }
}

export type DownloadResult =
  | { status: "ready"; version: string; file: string }
  | { status: "rejected"; version: string; reason: string };

/**
 * 下载更新包并验签（§11.3：Ed25519 平台签名为主、sha256 为完整性辅证——
 * 包 URL 与哈希同出一 feed 的自证形态已废除；签名对 feed 规范化串校验）。
 * 校验失败：拒装（产物清除）＋诊断事件留痕；成功：落 cache/updates 待用户确认。
 * 二次拉取带超时（默认 PACKAGE_FETCH_TIMEOUT_MS，测试可注入）。
 */
export async function downloadAndVerify(
  feedUrl: string,
  stagingDir: string,
  options?: { packageTimeoutMs?: number },
): Promise<DownloadResult> {
  const updatesDir = stagingDir;
  mkdirSync(updatesDir, { recursive: true });
  const clearUpdates = () => {
    for (const file of readdirSync(updatesDir)) rmSync(path.join(updatesDir, file));
  };
  const reject = (version: string, reason: string): DownloadResult => {
    // 拒装：清除一切半成品，不留可安装产物
    clearUpdates();
    recordDiagnostic(stagingDir, { at: new Date().toISOString(), version, reason });
    return { status: "rejected", version, reason };
  };
  let entry: FeedEntry;
  try {
    const response = await fetch(feedUrl, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      return reject("unknown", `feed 不可达: ${response.status}`);
    }
    entry = (await response.json()) as FeedEntry;
  } catch (err) {
    return reject("unknown", `feed 获取失败: ${String(err)}`);
  }
  // 平台签名（对 feed 规范化串）：验不过即拒装——篡改 feed 攻击面在此闭合
  if (!verifyFeedSignature(entry)) {
    return reject(entry.version, "平台签名校验失败（Ed25519，feed 可能被篡改）");
  }
  // 包 URL 协议白名单：仅 https（显式测试开关放行 http/file 供 Fake 源）
  if (!isAllowedPackageUrl(entry.url)) {
    return reject(entry.version, `更新包 URL 协议不在白名单（仅 https）: ${entry.url}`);
  }
  let response: Response;
  try {
    response = await fetch(entry.url, {
      signal: AbortSignal.timeout(options?.packageTimeoutMs ?? PACKAGE_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return reject(entry.version, `更新包拉取失败（超时 ${options?.packageTimeoutMs ?? PACKAGE_FETCH_TIMEOUT_MS}ms 或网络异常）: ${String(err)}`);
  }
  if (!response.ok) {
    return reject(entry.version, `更新包拉取失败: ${response.status}`);
  }
  const body = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== entry.sha256) {
    const reason = `sha256 校验失败（期望 ${entry.sha256.slice(0, 8)}… 实得 ${actual.slice(0, 8)}…）`;
    return reject(entry.version, reason);
  }
  const file = path.join(updatesDir, `uwork-${entry.version}.zip`);
  writeFileSync(file, body);
  return { status: "ready", version: entry.version, file };
}

export interface InstallAction {
  kind: "stage" | "switch" | "cleanup-tmp";
  target: string;
}

export interface InstallPlan {
  actions: InstallAction[];
  rollbackSlots: number;
}

/**
 * 安装计划（用户确认退出安装后执行）：先装新版再切流量（失败保留旧版回滚），
 * 仅清无活动/恢复操作占用的 tmp/；不触碰数据根账号层（§1.7 升级行）。
 */
export function buildInstallPlan(dataRoot: string, updateFile: string): InstallPlan {
  const actions: InstallAction[] = [
    { kind: "stage", target: path.join(path.dirname(updateFile), ".staging") },
    { kind: "switch", target: path.dirname(updateFile) },
    // 仅清 tmp/（§1.7：无活动/恢复引用才清；账号数据不动）
    { kind: "cleanup-tmp", target: path.join(dataRoot, "tmp") },
  ];
  return { actions, rollbackSlots: ROLLBACK_SLOTS };
}

/**
 * 安装前重验：重新拉取 feed 并校验平台签名、版本一致、URL 白名单与本地包摘要。
 * 任何失败都不启动安装器（旧版保持可用）。
 */
export async function reverifyPendingPackage(
  feedUrl: string,
  file: string,
  expectedVersion: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (feedUrl === "") return { ok: false, reason: "未配置更新源" };
  let entry: FeedEntry;
  try {
    const response = await fetch(feedUrl, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return { ok: false, reason: `更新源不可达（${response.status}）` };
    entry = (await response.json()) as FeedEntry;
  } catch {
    return { ok: false, reason: "更新源获取失败" };
  }
  if (!verifyFeedSignature(entry)) return { ok: false, reason: "平台签名校验失败" };
  if (entry.channel !== UPDATE_CHANNEL) return { ok: false, reason: "更新通道不可用" };
  if (entry.version !== expectedVersion) return { ok: false, reason: "更新源版本与待安装包不一致" };
  if (!isAllowedPackageUrl(entry.url)) return { ok: false, reason: "更新包 URL 不在白名单" };
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    return { ok: false, reason: "待安装更新包不存在或不可读" };
  }
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== entry.sha256) return { ok: false, reason: "更新包摘要校验失败" };
  return { ok: true };
}

/** 检查调度：从未检查→查；距上次 ≥1 日→查；否则不查。 */
export function decideNextCheck(now: number, lastCheck: number | null): boolean {
  if (lastCheck === null) return true;
  return now - lastCheck >= DAILY_MS;
}
