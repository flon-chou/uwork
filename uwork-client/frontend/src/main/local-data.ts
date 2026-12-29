/**
 * 本地数据清理域（US-CLI-52；§11.18.6）。
 *
 * 单一占用入口：下载/导入/更新生产者在创建文件前登记占用，结束后释放；
 * 清理取同一排他入口（不与新写者并发）。内核的持久安装/恢复引用与 KB 作业
 * 经 ``GET /v1/local-data/state`` 读取，清理与安装/恢复读同一记录。
 *
 * 清理只作用固定白名单：用户工作文件、其他账号、共享能力、设备身份与云端权益
 * 一律保留；绝不递归删除整个数据根或账号目录。
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { app } from "electron";
import { accountDir, dataRoot, localDataClearFile } from "./paths";
import {
  activeAccountId,
  endLocalDataClearBoundary,
  beginLocalDataClearBoundary,
  supervisor,
  suspendAccountForLocalClear,
} from "./auth";
import { clearNotificationState } from "./notifications";
import { removeAccountComposerMappings } from "./settings";
import { resetAttachmentOwnership } from "./attachment-state";
import {
  readClearOperation,
  removeClearOperation,
  writeClearOperation,
  type ClearOperation,
} from "./local-data-record";

export const LOCAL_DATA_KINDS = ["cache", "temporary", "history_logs", "account"] as const;
export type LocalDataKind = typeof LOCAL_DATA_KINDS[number];

/** 本产品专用目录（§1.3）：与用户下载分目录，不按 mtime 或后缀猜归属。 */
const CACHE_DIRS = ["capability-downloads", "import-staging"] as const;
/** 更新暂存：已确认更新包属待安装制品，不在自动清理范围（只统计并计入跳过）。 */
const UPDATE_STAGING_DIR = "update-staging";

/** 占用登记（主进程自产文件；内核持久占用另由 /v1/local-data/state 提供）。 */
const occupiedPaths = new Set<string>();
/** 清理排他：清理期间拒绝新占用登记，避免先扫描后写者进入。 */
let clearing = false;

/** 登记占用（创建/打开文件前调用）。 */
export function reservePath(target: string): void {
  if (clearing) throw new Error("正在清理本地数据，请稍后重试");
  occupiedPaths.add(path.resolve(target));
}

/** 释放占用（操作结束、句柄关闭后调用）。 */
export function releasePath(target: string): void {
  occupiedPaths.delete(path.resolve(target));
}

export function isOccupied(target: string): boolean {
  const resolved = path.resolve(target);
  for (const entry of occupiedPaths) {
    if (resolved === entry || resolved.startsWith(`${entry}${path.sep}`)) return true;
    if (entry.startsWith(`${resolved}${path.sep}`)) return true;
  }
  return false;
}

/** 占用快照（测试与诊断用）。 */
export function occupiedSnapshot(): string[] {
  return [...occupiedPaths];
}

export interface KernelOccupancy {
  status: "ok" | "none" | "unknown";
  busy: boolean;
  paths: string[];
  blockers: string[];
}

function kernelPathBlocked(target: string, kernel: KernelOccupancy | undefined): boolean {
  if (kernel === undefined) return false;
  const resolved = path.resolve(target);
  return kernel.paths.some((entry) => {
    const blocked = path.resolve(entry);
    return resolved === blocked || resolved.startsWith(`${blocked}${path.sep}`);
  });
}

function isBlocked(target: string, kernel?: KernelOccupancy): boolean {
  return isOccupied(target) || kernelPathBlocked(target, kernel);
}

interface RawKernelState {
  running?: unknown;
  waiting?: unknown;
  sealed?: unknown;
  installs?: unknown;
  kb_jobs?: unknown;
  unknown_occupancy?: unknown;
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function supervisorAccount(): string | null {
  return (supervisor as { account?: string | null }).account ?? null;
}

function parseKernelState(body: RawKernelState): KernelOccupancy {
  const running = numberOrZero(body.running);
  const waiting = numberOrZero(body.waiting);
  const sealed = numberOrZero(body.sealed);
  const installs = Array.isArray(body.installs) ? body.installs : [];
  const kbJobs = Array.isArray(body.kb_jobs) ? body.kb_jobs : [];
  const unknown = numberOrZero(body.unknown_occupancy)
    + (Array.isArray(body.unknown_occupancy) ? body.unknown_occupancy.length : 0);
  const paths: string[] = [];
  for (const raw of installs) {
    if (typeof raw === "object" && raw !== null) {
      const staging = (raw as Record<string, unknown>).staging_path;
      if (typeof staging === "string" && staging !== "") paths.push(staging);
    }
  }
  const blockers: string[] = [];
  if (running > 0) blockers.push(`仍有 ${running} 个任务正在执行`);
  if (waiting > 0) blockers.push(`仍有 ${waiting} 个任务等待确认`);
  if (sealed > 0) blockers.push(`仍有 ${sealed} 个任务处于封账中`);
  if (installs.length > 0) blockers.push(`仍有 ${installs.length} 个安装或恢复操作在途`);
  if (kbJobs.length > 0) blockers.push(`仍有 ${kbJobs.length} 个知识库后台作业在运行`);
  if (unknown > 0) blockers.push("有占用状态无法确认");
  const busy = blockers.length > 0;
  return { status: "ok", busy, paths, blockers };
}

/**
 * 读取内核占用快照（缓存/临时清理与账号清除共用）：
 * 内核未启动且无活跃账号＝none；账号运行时未就绪或读取失败＝unknown（不冒充空闲）。
 */
export async function readKernelOccupancy(): Promise<KernelOccupancy> {
  const account = supervisorAccount();
  if (account === null) {
    if (activeAccountId() !== null) {
      return { status: "unknown", busy: true, paths: [], blockers: ["内核账号运行时未就绪"] };
    }
    return { status: "none", busy: false, paths: [], blockers: [] };
  }
  try {
    const response = await supervisor.request("/v1/local-data/state", {
      headers: {
        accept: "application/json",
        "x-uwork-kernel-ticket": supervisor.ticket(account),
      },
    });
    if (!response.ok) {
      return {
        status: "unknown",
        busy: true,
        paths: [],
        blockers: [`读取内核占用状态失败（HTTP ${response.status}）`],
      };
    }
    const body = await response.json() as RawKernelState;
    return parseKernelState(body);
  } catch {
    return { status: "unknown", busy: true, paths: [], blockers: ["无法确认内核占用状态"] };
  }
}

async function postKernelQuiesce(accountId: string): Promise<{ ok: boolean; blockers: string[] }> {
  try {
    const response = await supervisor.request("/v1/local-data/quiesce", {
      method: "POST",
      headers: { "x-uwork-kernel-ticket": supervisor.ticket(accountId) },
    });
    if (!response.ok) {
      return { ok: false, blockers: [`内核拒绝封账（HTTP ${response.status}）`] };
    }
    const body = await response.json() as { ok?: boolean; blockers?: unknown };
    const blockers = Array.isArray(body.blockers)
      ? body.blockers.map((item) => {
          if (typeof item === "object" && item !== null) {
            const record = item as { kind?: unknown; detail?: unknown };
            return typeof record.detail === "string" ? record.detail : String(record.kind ?? "blocked");
          }
          return String(item);
        })
      : [];
    return { ok: body.ok === true, blockers };
  } catch (error) {
    return {
      ok: false,
      blockers: [`无法确认内核空闲状态：${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

export interface LocalDataCategory {
  kind: LocalDataKind;
  label: string;
  bytes: number;
  files: number;
  directories: number;
  clearable: boolean;
  skipped: number;
  reason?: string;
}

export interface LocalDataView {
  categories: LocalDataCategory[];
  account: { account_id: string | null; active: boolean };
}

interface UsageResult {
  bytes: number;
  files: number;
  directories: number;
  skipped: number;
  error?: string;
}

/** 统计固定根（lstat，不跟随符号链接；跳过占用与内核引用）。 */
function measure(root: string, kernel?: KernelOccupancy): UsageResult {
  if (!existsSync(root)) return { bytes: 0, files: 0, directories: 0, skipped: 0 };
  let bytes = 0;
  let files = 0;
  let directories = 0;
  let skipped = 0;
  const visit = (current: string): void => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true }) as unknown as import("node:fs").Dirent[];
    } catch {
      skipped += 1;
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      let stats;
      try {
        stats = lstatSync(full);
      } catch {
        skipped += 1;
        continue;
      }
      if (stats.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      if (isBlocked(full, kernel)) {
        skipped += 1;
        continue;
      }
      if (stats.isDirectory()) {
        directories += 1;
        visit(full);
      } else if (stats.isFile()) {
        files += 1;
        bytes += stats.size;
      }
    }
  };
  try {
    visit(root);
  } catch (error) {
    return { bytes, files, directories, skipped, error: error instanceof Error ? error.name : "unknown" };
  }
  return { bytes, files, directories, skipped };
}

/** 历史日志统计：只统计可清理的已关闭滚动文件，当前日志/退出证据/未知文件计入跳过。 */
function measureHistoryLogs(kernel?: KernelOccupancy): UsageResult {
  const logs = path.join(dataRoot(), "logs");
  const result: UsageResult = { bytes: 0, files: 0, directories: 0, skipped: 0 };
  if (!existsSync(logs)) return result;
  try {
    for (const entry of readdirSync(logs, { withFileTypes: true })) {
      const full = path.join(logs, entry.name);
      if (!entry.isFile() || !/^(main|kernel)\.log\.\d+$/.test(entry.name) || isBlocked(full, kernel)) {
        result.skipped += 1;
        continue;
      }
      try {
        result.bytes += statSync(full).size;
        result.files += 1;
      } catch {
        result.skipped += 1;
      }
    }
  } catch {
    result.skipped += 1;
    result.error = "unreadable";
  }
  return result;
}

/** 清空目录内容（不删目录本身；跳过占用、内核引用与符号链接）。 */
function clearDirectory(
  root: string,
  kernel?: KernelOccupancy,
): { clearedBytes: number; clearedFiles: number; skipped: number; failed: number } {
  let clearedBytes = 0;
  let clearedFiles = 0;
  let skipped = 0;
  let failed = 0;
  if (!existsSync(root)) return { clearedBytes, clearedFiles, skipped, failed };
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true }) as unknown as import("node:fs").Dirent[];
  } catch {
    return { clearedBytes, clearedFiles, skipped: skipped + 1, failed: failed + 1 };
  }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (isBlocked(full, kernel)) {
      skipped += 1;
      continue;
    }
    try {
      const stats = lstatSync(full);
      if (stats.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      rmSync(full, { recursive: true, force: true });
      if (stats.isFile()) {
        clearedFiles += 1;
        clearedBytes += stats.size;
      }
    } catch {
      failed += 1;
    }
  }
  return { clearedBytes, clearedFiles, skipped, failed };
}

/** 滚动历史日志（只删已关闭的 .1/.2/.3 轮转文件，不动当前日志与退出证据）。 */
function clearHistoryLogs(kernel?: KernelOccupancy): {
  clearedBytes: number;
  clearedFiles: number;
  skipped: number;
  failed: number;
} {
  const logs = path.join(dataRoot(), "logs");
  let clearedBytes = 0;
  let clearedFiles = 0;
  let skipped = 0;
  let failed = 0;
  if (!existsSync(logs)) return { clearedBytes, clearedFiles, skipped, failed };
  const protectedNames = new Set(["main.log", "kernel.log", "kernel-exit.log"]);
  for (const entry of readdirSync(logs, { withFileTypes: true })) {
    if (protectedNames.has(entry.name)) {
      skipped += 1;
      continue;
    }
    if (!entry.isFile() || !/^(main|kernel)\.log\.\d+$/.test(entry.name)) {
      skipped += 1; // 未知文件不按历史日志处理
      continue;
    }
    const full = path.join(logs, entry.name);
    if (isBlocked(full, kernel)) {
      skipped += 1;
      continue;
    }
    try {
      const size = statSync(full).size;
      rmSync(full, { force: true });
      clearedFiles += 1;
      clearedBytes += size;
    } catch {
      failed += 1;
    }
  }
  return { clearedBytes, clearedFiles, skipped, failed };
}

/** 读取本地数据视图（分类统计；可选内核占用快照用于排除引用）。 */
export function readLocalDataView(kernel?: KernelOccupancy): LocalDataView {
  const accountId = activeAccountId();
  const cacheRoot = path.join(dataRoot(), "cache");
  let cacheUsage: UsageResult = { bytes: 0, files: 0, directories: 0, skipped: 0 };
  for (const name of CACHE_DIRS) {
    const part = measure(path.join(cacheRoot, name), kernel);
    cacheUsage = {
      bytes: cacheUsage.bytes + part.bytes,
      files: cacheUsage.files + part.files,
      directories: cacheUsage.directories + part.directories,
      skipped: cacheUsage.skipped + part.skipped,
    };
  }
  const tempUsage = measure(path.join(dataRoot(), "tmp"), kernel);
  const logUsage = measureHistoryLogs(kernel);
  const updateUsage = measure(path.join(cacheRoot, UPDATE_STAGING_DIR));

  const kernelUnknown = kernel !== undefined && kernel.status === "unknown";
  const tempBlocked = kernel !== undefined && (kernel.status === "unknown" || kernel.busy);
  const categories: LocalDataCategory[] = [
    {
      kind: "cache",
      label: "应用缓存（能力下载与导入暂存）",
      bytes: cacheUsage.bytes,
      files: cacheUsage.files,
      directories: cacheUsage.directories,
      clearable: cacheUsage.files > 0 && !clearing,
      skipped: cacheUsage.skipped + updateUsage.files + updateUsage.directories,
      ...(updateUsage.files > 0
        ? { reason: "更新暂存属待安装制品，不随缓存清理（已计入跳过）" }
        : {}),
    },
    {
      kind: "temporary",
      label: "临时文件（安装暂存与锁）",
      bytes: tempUsage.bytes,
      files: tempUsage.files,
      directories: tempUsage.directories,
      clearable: tempUsage.files > 0 && !tempBlocked && !clearing,
      skipped: tempUsage.skipped,
      ...(tempBlocked
        ? {
            reason: kernelUnknown
              ? "无法确认内核运行状态，暂不能清理临时文件"
              : "内核仍有任务或安装作业，暂不能清理临时文件",
          }
        : {}),
    },
    {
      kind: "history_logs",
      label: "历史日志（已关闭的滚动日志）",
      bytes: logUsage.bytes,
      files: logUsage.files,
      directories: logUsage.directories,
      clearable: logUsage.files > 0 && !clearing,
      skipped: logUsage.skipped,
    },
    {
      kind: "account",
      label: "当前账号本地数据",
      bytes: 0,
      files: 0,
      directories: 0,
      clearable: accountId !== null && !clearing,
      skipped: 0,
      ...(accountId === null ? { reason: "未登录账号" } : {}),
    },
  ];
  return { categories, account: { account_id: accountId, active: accountId !== null } };
}

export interface ClearResult {
  kind: LocalDataKind;
  cleared_bytes: number;
  cleared_files: number;
  skipped: number;
  failed: number;
  message?: string;
  logged_out?: boolean;
  /** 操作记录已持久化且未成功：需进入登录前恢复面继续或停止。 */
  requires_recovery?: boolean;
}

/** 分类清理（缓存/临时/历史日志）；账号清理由独立流程处理。 */
export function clearCategory(kind: LocalDataKind, kernel?: KernelOccupancy): ClearResult {
  if (kind === "account") {
    throw new Error("当前账号数据清除须经账号清除流程");
  }
  if (clearing) throw new Error("已有清理操作正在进行");
  clearing = true;
  try {
    if (kind === "history_logs") {
      const result = clearHistoryLogs(kernel);
      return {
        kind,
        cleared_bytes: result.clearedBytes,
        cleared_files: result.clearedFiles,
        skipped: result.skipped,
        failed: result.failed,
      };
    }
    if (kind === "temporary" && kernel !== undefined
      && (kernel.status === "unknown" || kernel.busy)) {
      return {
        kind,
        cleared_bytes: 0,
        cleared_files: 0,
        skipped: 0,
        failed: 1,
        message: kernel.status === "unknown"
          ? "无法确认内核运行状态，暂不清理临时文件。"
          : `内核仍有在途操作：${kernel.blockers.join("；")}`,
      };
    }
    const root = kind === "cache"
      ? CACHE_DIRS.map((name) => path.join(dataRoot(), "cache", name))
      : [path.join(dataRoot(), "tmp")];
    let clearedBytes = 0;
    let clearedFiles = 0;
    let skipped = 0;
    let failed = 0;
    for (const target of root) {
      const result = clearDirectory(target, kernel);
      clearedBytes += result.clearedBytes;
      clearedFiles += result.clearedFiles;
      skipped += result.skipped;
      failed += result.failed;
    }
    return { kind, cleared_bytes: clearedBytes, cleared_files: clearedFiles, skipped, failed };
  } finally {
    clearing = false;
  }
}

// —— 当前账号本地数据清除（操作记录驱动；§11.18.6）——

export type { ClearOperation };

/** 当前清除操作记录（登录前恢复面读取）。 */
export function getClearOperation(): ClearOperation | null {
  return readClearOperation();
}

/** 账号清除白名单（§11.18.6；只作用当前账号，不递归删整个数据根或账号目录）。 */
function accountClearTargets(accountId: string): string[] {
  const dir = accountDir(accountId);
  const targets: string[] = [
    path.join(dir, "engine.db"),
    path.join(dir, "engine.db-wal"),
    path.join(dir, "engine.db-shm"),
    path.join(dir, "platform.db"),
    path.join(dir, "platform.db-wal"),
    path.join(dir, "platform.db-shm"),
    path.join(dir, "session-read.json"),
    path.join(dir, "notification-state.json"),
    path.join(dir, "notification-state.json.removed"),
    path.join(dir, "personal-preference.json"),
    path.join(dir, "memory"),
    path.join(dir, "knowledge_bases"),
    path.join(dir, "capabilities"),
    path.join(dir, "skills"),
    path.join(dir, "hooks"),
    path.join(dir, "hook-data"),
  ];
  if (existsSync(dir)) {
    try {
      for (const entry of readdirSync(dir)) {
        if (
          entry.startsWith(".notification-state.json.tmp-")
          || (entry.startsWith(".personal-preference.json.") && entry.endsWith(".tmp"))
          || (entry.startsWith(".hooks.json.") && entry.endsWith(".tmp"))
        ) {
          targets.push(path.join(dir, entry));
        }
      }
    } catch {
      // 目录读取失败由删除阶段计数
    }
  }
  const agents = path.join(dir, "agents");
  if (existsSync(agents)) {
    try {
      for (const entry of readdirSync(agents, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        for (const internal of ["data", "skills", "sessions", ".mcp"]) {
          targets.push(path.join(agents, entry.name, internal));
        }
      }
    } catch {
      // 目录读取失败由删除阶段计数
    }
  }
  const userData = app.getPath("userData");
  const encoded = encodeURIComponent(accountId);
  targets.push(
    path.join(userData, "auth-session.enc"),
    path.join(userData, "gateway-tokens", `${encoded}.enc`),
    path.join(userData, "gateway-tokens", `${encoded}.enc.tmp`),
    path.join(userData, "connector-secrets", `${encoded}.enc`),
    path.join(userData, "connector-secrets", `${encoded}.enc.tmp`),
    path.join(userData, "custom-model-keys", `${encoded}.enc`),
    path.join(userData, "custom-model-keys", `${encoded}.enc.tmp`),
  );
  try {
    for (const entry of readdirSync(userData)) {
      if (/^auth-session\.enc\.\d+\.tmp$/.test(entry)) {
        targets.push(path.join(userData, entry));
      }
    }
  } catch {
    // 无权限读取时不追加临时文件
  }
  return targets;
}

function deleteWhitelisted(targets: string[]): {
  clearedFiles: number;
  clearedBytes: number;
  failed: number;
} {
  let clearedFiles = 0;
  let clearedBytes = 0;
  let failed = 0;
  for (const target of targets) {
    if (!existsSync(target)) continue;
    try {
      const stats = lstatSync(target);
      if (stats.isDirectory()) {
        rmSync(target, { recursive: true, force: true });
      } else {
        clearedBytes += stats.size;
        rmSync(target, { force: true });
      }
      clearedFiles += 1;
    } catch {
      failed += 1;
    }
  }
  return { clearedFiles, clearedBytes, failed };
}

export interface ClearAccountGuards {
  /** 主进程向渲染层请求全部打开文件未保存摘要（绑定窗口/账号/请求ID）。 */
  exitSummary: () => Promise<{
    unsaved_files: { name: string; path: string }[];
    unsaved_unknown: boolean;
  }>;
}

function blockedResult(message: string, requiresRecovery = false): ClearResult {
  return {
    kind: "account",
    cleared_bytes: 0,
    cleared_files: 0,
    skipped: 0,
    failed: 1,
    message,
    ...(requiresRecovery ? { requires_recovery: true } : {}),
  };
}

function persistPhase(operation: ClearOperation, phase: string, status?: ClearOperation["status"]): void {
  operation.phase = phase;
  if (status !== undefined) operation.status = status;
  operation.updated_at = new Date().toISOString();
  writeClearOperation(operation);
}

async function preflightOpenFiles(guards: ClearAccountGuards | undefined): Promise<string | null> {
  if (guards === undefined) return "无法确认打开文件的保存状态";
  try {
    const summary = await guards.exitSummary();
    if (summary.unsaved_unknown) return "无法确认打开文件的未保存状态，暂不执行清除。";
    if (summary.unsaved_files.length > 0) {
      const names = summary.unsaved_files.map((file) => file.name).join("、");
      return `还有 ${summary.unsaved_files.length} 个文件未保存：${names}。请先保存后再清除。`;
    }
    return null;
  } catch {
    return "无法确认打开文件的未保存状态，暂不执行清除。";
  }
}

async function preflightKernel(): Promise<string | null> {
  const occupancy = await readKernelOccupancy();
  if (occupancy.status === "unknown") {
    return occupancy.blockers.join("；") || "无法确认内核运行状态，暂不执行清除。";
  }
  if (occupancy.busy) {
    return `内核仍有在途操作：${occupancy.blockers.join("；")}。请先结束对应操作。`;
  }
  return null;
}

async function confirmKernelQuiesced(): Promise<string | null> {
  const account = supervisorAccount();
  if (account !== null) {
    const result = await postKernelQuiesce(account);
    if (!result.ok) {
      return `内核存在在途操作：${result.blockers.join("；") || "未知阻塞"}`;
    }
  }
  return null;
}

async function stopKernelIfNeeded(): Promise<void> {
  if (supervisorAccount() !== null) {
    await supervisor.stop();
  }
}

function finalizeAccountClear(accountId: string): void {
  try {
    removeAccountComposerMappings(dataRoot(), accountId);
  } catch {
    // 设备配置损坏时不改写原件；不影响已完成的账号数据删除
  }
  clearNotificationState(accountId);
  resetAttachmentOwnership();
  removeClearOperation();
}

/**
 * 账号本地数据清除。
 *
 * 顺序：检查全部打开文件未保存状态与内核运行态 → 持久化操作记录 → 挂起认证域
 * （阻断自动恢复与迟到写入、清持久登录会话）→ 内核封账并阻止新作业进入 →
 * 停写者（内核）→ 按白名单删除 → 成功才移除记录并清理映射/通知状态。
 */
export async function clearAccountData(
  accountId: string,
  guards?: ClearAccountGuards,
): Promise<ClearResult> {
  if (clearing) throw new Error("已有清理操作正在进行");
  clearing = true;
  try {
    const openFileBlocker = await preflightOpenFiles(guards);
    if (openFileBlocker !== null) return blockedResult(openFileBlocker);
    const kernelBlocker = await preflightKernel();
    if (kernelBlocker !== null) return blockedResult(kernelBlocker);

    const operation: ClearOperation = {
      operation_id: `ldc-${Date.now().toString(36)}`,
      account_id: accountId,
      categories: ["account"],
      phase: "recorded",
      status: "running",
      updated_at: new Date().toISOString(),
    };
    writeClearOperation(operation);

    await suspendAccountForLocalClear(accountId);
    persistPhase(operation, "quiescing");
    const quiesceBlocker = await confirmKernelQuiesced();
    if (quiesceBlocker !== null) {
      persistPhase(operation, "blocked");
      return blockedResult(quiesceBlocker, true);
    }
    persistPhase(operation, "stopping");
    await stopKernelIfNeeded();
    persistPhase(operation, "deleting");
    const deleted = deleteWhitelisted(accountClearTargets(accountId));
    if (deleted.failed > 0) {
      persistPhase(operation, "partial");
      return {
        kind: "account",
        cleared_bytes: deleted.clearedBytes,
        cleared_files: deleted.clearedFiles,
        skipped: 0,
        failed: deleted.failed,
        message: "部分文件删除失败，操作记录已保留，可继续清除。",
        requires_recovery: true,
      };
    }
    finalizeAccountClear(accountId);
    return {
      kind: "account",
      cleared_bytes: deleted.clearedBytes,
      cleared_files: deleted.clearedFiles,
      skipped: 0,
      failed: 0,
      logged_out: true,
    };
  } finally {
    endLocalDataClearBoundary();
    clearing = false;
  }
}

/** 继续清除（只处理记录中的范围；不依赖已被停止的内核）。 */
export async function continueClearOperation(
  operationId: string,
  guards?: ClearAccountGuards,
): Promise<ClearResult> {
  const operation = readClearOperation();
  if (operation === null || operation.operation_id !== operationId) {
    throw new Error("清除操作不存在或操作 ID 不匹配");
  }
  if (operation.status === "stopped") {
    throw new Error("该清除操作已停止，需重新认证后才能再次清除");
  }
  if (clearing) throw new Error("已有清理操作正在进行");
  clearing = true;
  try {
    const accountId = operation.account_id;
    const needsKernelPhase = operation.phase === "recorded" || operation.phase === "quiescing";
    if (needsKernelPhase) {
      if (guards !== undefined) {
        const openFileBlocker = await preflightOpenFiles(guards);
        if (openFileBlocker !== null) return blockedResult(openFileBlocker);
      }
      const kernelBlocker = await preflightKernel();
      if (kernelBlocker !== null) {
        persistPhase(operation, "blocked");
        return blockedResult(kernelBlocker, true);
      }
    }
    await suspendAccountForLocalClear(accountId);
    if (operation.phase !== "stopping" && operation.phase !== "deleting" && operation.phase !== "partial") {
      persistPhase(operation, "quiescing");
      const quiesceBlocker = await confirmKernelQuiesced();
      if (quiesceBlocker !== null) {
        persistPhase(operation, "blocked");
        return blockedResult(quiesceBlocker, true);
      }
    }
    if (supervisorAccount() === accountId) {
      persistPhase(operation, "stopping");
      await supervisor.stop();
    }
    persistPhase(operation, "deleting");
    const deleted = deleteWhitelisted(accountClearTargets(accountId));
    if (deleted.failed > 0) {
      persistPhase(operation, "partial");
      return {
        kind: "account",
        cleared_bytes: deleted.clearedBytes,
        cleared_files: deleted.clearedFiles,
        skipped: 0,
        failed: deleted.failed,
        message: "部分文件删除失败，操作记录已保留，可继续清除。",
        requires_recovery: true,
      };
    }
    finalizeAccountClear(accountId);
    return {
      kind: "account",
      cleared_bytes: deleted.clearedBytes,
      cleared_files: deleted.clearedFiles,
      skipped: 0,
      failed: 0,
      logged_out: true,
    };
  } finally {
    endLocalDataClearBoundary();
    clearing = false;
  }
}

/** 停止清除（保留剩余；停止态持久化并阻断自动恢复，直到主动重新认证）。 */
export function stopClearOperation(operationId: string): { status: string; remaining: string[] } {
  const operation = readClearOperation();
  if (operation === null || operation.operation_id !== operationId) {
    throw new Error("清除操作不存在或操作 ID 不匹配");
  }
  operation.status = "stopped";
  operation.phase = "stopped";
  operation.updated_at = new Date().toISOString();
  writeClearOperation(operation);
  return { status: "stopped", remaining: operation.categories };
}
