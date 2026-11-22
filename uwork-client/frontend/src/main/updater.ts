/**
 * 应用内更新策略层（阶段 5 T-d08；§11.3/P-9；US-CLI-56）：electron-updater 形态的策略薄层
 * ——检查时机（启动延迟＋每日＋手动）、发现仅提示、下载落 cache/、sha256 验签失败拒装
 * ＋元数据级诊断事件、安装用户确认、失败保留两份回滚位、stable 通道（MVP 唯一通道）。
 * 本文件为纯 node 逻辑（零 electron 导入，Fake 更新源可测）；electron-updater 挂接见
 * updater-ipc.ts。真机签名/公证/更新服务链路无授权环境——按 Q-6 记阻断不冒称。
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 当前应用版本（electron-updater 生产形态取 app.getVersion()；策略层以常量注入测试）。 */
export const CURRENT_VERSION = "0.1.0";
/** MVP 唯一通道（P-9；§11.3 值级遗留：通道集合与灰度为阶段 6 演进位）。 */
export const UPDATE_CHANNEL = "stable";
/** 启动延迟检查（§11.3 示例 30s；不阻塞冷启动）。 */
export const STARTUP_DELAY_MS = 30_000;
/** 每日检查间隔。 */
const DAILY_MS = 24 * 3600 * 1000;
/** 失败回滚位数量（§1.7 升级行：更新器保留两份应用回滚位）。 */
export const ROLLBACK_SLOTS = 2;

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

/** 检查更新（发现仅提示，不自动下载；断网/不可达静默跳过）。 */
export async function checkForUpdate(feedUrl: string, currentVersion: string): Promise<CheckResult> {
  try {
    const response = await fetch(feedUrl, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { status: "silent-skip" };
    const entry = (await response.json()) as FeedEntry;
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
 * 下载更新包并验签（sha256；§11.3 更新包平台签名＋哈希校验）。
 * 校验失败：拒装（产物清除）＋诊断事件留痕；成功：落 cache/updates 待用户确认。
 */
export async function downloadAndVerify(feedUrl: string, cacheDir: string): Promise<DownloadResult> {
  const updatesDir = path.join(cacheDir, "updates");
  mkdirSync(updatesDir, { recursive: true });
  let entry: FeedEntry;
  try {
    const response = await fetch(feedUrl, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      recordDiagnostic(cacheDir, { at: new Date().toISOString(), version: "unknown", reason: `feed 不可达: ${response.status}` });
      return { status: "rejected", version: "unknown", reason: `feed 不可达: ${response.status}` };
    }
    entry = (await response.json()) as FeedEntry;
  } catch (err) {
    const reason = `feed 获取失败: ${String(err)}`;
    recordDiagnostic(cacheDir, { at: new Date().toISOString(), version: "unknown", reason });
    return { status: "rejected", version: "unknown", reason };
  }
  const body = Buffer.from(await (await fetch(entry.url)).arrayBuffer());
  const actual = createHash("sha256").update(body).digest("hex");
  if (actual !== entry.sha256) {
    const reason = `sha256 校验失败（期望 ${entry.sha256.slice(0, 8)}… 实得 ${actual.slice(0, 8)}…）`;
    // 拒装：清除一切半成品，不留可安装产物
    for (const file of readdirSync(updatesDir)) rmSync(path.join(updatesDir, file));
    recordDiagnostic(cacheDir, { at: new Date().toISOString(), version: entry.version, reason });
    return { status: "rejected", version: entry.version, reason };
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

/** 检查调度：从未检查→查；距上次 ≥1 日→查；否则不查。 */
export function decideNextCheck(now: number, lastCheck: number | null): boolean {
  if (lastCheck === null) return true;
  return now - lastCheck >= DAILY_MS;
}
