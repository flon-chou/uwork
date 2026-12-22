/**
 * 日志与崩溃目录清理、kernel-exit 安全证据、正常退出标记（§12.10/§1.4）。
 * 保留上限按“保持较小体积”口径：日志总量 100MB、崩溃转储 100MB、保留 7 天；仍支持注入覆盖。
 * 路径只经 paths.ts 生成物访问（GUARDRAIL-05）。
 */

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { crashDir, logsDir, tmpDir } from "./paths";
import { formatTimestamp } from "./logging";
import { isAccountKey, requireAccountKey } from "../shared/safe-ids";

/** 保留上限默认值（保持较小体积）：日志总量 100MB、崩溃转储 100MB、保留 7 天；可注入覆盖。 */
export const LOGS_SOFT_LIMIT_BYTES = 100 * 1024 * 1024;
export const CRASH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const CRASH_SOFT_LIMIT_BYTES = 100 * 1024 * 1024;

const CLEAN_EXIT_MARKER_FILE = "clean-exit.marker";
const MAIN_FILE_PATTERN = /^main\.log(?:\.\d+)?$/;
const KERNEL_EXIT_FILE_PATTERN = /^kernel-exit-(.+)\.log$/;
const KERNEL_FILE_PATTERN = /^kernel-(.+)\.log(?:\.\d+)?$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2})$/;
const SIGNAL_PATTERN = /^[A-Z0-9]{1,16}$/;

function isLegalKey(key: string): boolean {
  return key === "bootstrap" || isAccountKey(key);
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object"
    && error !== null
    && (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

interface LogEntry {
  name: string;
  file: string;
  size: number;
  mtimeMs: number;
}

interface Family {
  entries: LogEntry[];
  totalBytes: number;
  latestMtime: number;
}

/**
 * 文件所属日志族：`main`、`kernel-<key>`（含该账号的退出证据）；
 * 只接受 main.log*、kernel-<合法 key>.log*、kernel-exit-<合法 key>.log。
 */
export function familyOfLogFile(fileName: string): string | null {
  if (MAIN_FILE_PATTERN.test(fileName)) return "main";
  const exitMatch = KERNEL_EXIT_FILE_PATTERN.exec(fileName);
  if (exitMatch !== null && isLegalKey(exitMatch[1])) return `kernel-${exitMatch[1]}`;
  const kernelMatch = KERNEL_FILE_PATTERN.exec(fileName);
  if (kernelMatch !== null && isLegalKey(kernelMatch[1])) return `kernel-${kernelMatch[1]}`;
  return null;
}

export interface LogsCleanupOptions {
  maxTotalBytes?: number;
  /** 保护不删的账号键（活跃/待拉起账号）；main 族始终保护。 */
  protectedAccountKeys?: string[];
}

export interface LogsCleanupResult {
  removedFamilies: string[];
  totalBytes: number;
  overLimit: boolean;
}

/** `logs/` 超软上限时按最旧写入的账号日志族整族删除；删除失败如实保留。 */
export function cleanupLogsDir(options: LogsCleanupOptions = {}): LogsCleanupResult {
  const maxTotalBytes = options.maxTotalBytes ?? LOGS_SOFT_LIMIT_BYTES;
  const protectedFamilies = new Set<string>(["main"]);
  for (const key of options.protectedAccountKeys ?? []) {
    if (isLegalKey(key)) protectedFamilies.add(`kernel-${key}`);
  }

  let names: string[];
  try {
    names = readdirSync(logsDir(), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return { removedFamilies: [], totalBytes: 0, overLimit: false };
  }

  const directory = logsDir();
  const families = new Map<string, Family>();
  let totalBytes = 0;
  for (const name of names) {
    const family = familyOfLogFile(name);
    if (family === null) continue;
    const file = path.join(directory, name);
    let stat;
    try {
      stat = statSync(file);
    } catch {
      continue;
    }
    const entry: LogEntry = { name, file, size: stat.size, mtimeMs: stat.mtimeMs };
    totalBytes += stat.size;
    const current = families.get(family);
    if (current === undefined) {
      families.set(family, {
        entries: [entry],
        totalBytes: entry.size,
        latestMtime: entry.mtimeMs,
      });
    } else {
      current.entries.push(entry);
      current.totalBytes += entry.size;
      current.latestMtime = Math.max(current.latestMtime, entry.mtimeMs);
    }
  }

  const removedFamilies: string[] = [];
  const remaining = new Map(families);
  while (totalBytes > maxTotalBytes) {
    let candidate: [string, Family] | null = null;
    for (const item of remaining) {
      const [family] = item;
      if (protectedFamilies.has(family)) continue;
      if (
        candidate === null
        || item[1].latestMtime < candidate[1].latestMtime
        || (item[1].latestMtime === candidate[1].latestMtime && family < candidate[0])
      ) {
        candidate = item;
      }
    }
    if (candidate === null) break;

    const [family, info] = candidate;
    let failed = false;
    for (const entry of info.entries) {
      try {
        unlinkSync(entry.file);
        totalBytes -= entry.size;
      } catch (error) {
        if (isMissing(error)) {
          totalBytes -= entry.size;
          continue;
        }
        failed = true;
      }
    }
    if (failed) {
      remaining.delete(family);
      break;
    }
    removedFamilies.push(family);
    remaining.delete(family);
  }

  return { removedFamilies, totalBytes, overLimit: totalBytes > maxTotalBytes };
}

export interface CrashCleanupOptions {
  maxAgeMs?: number;
  maxTotalBytes?: number;
  now?: number;
}

export interface CrashCleanupResult {
  removed: number;
  totalBytes: number;
  overLimit: boolean;
}

function removeFile(file: string): boolean {
  try {
    unlinkSync(file);
    return true;
  } catch (error) {
    return isMissing(error);
  }
}

/** `crash/` 先删超过保留期，再按最旧 mtime 删至容量上限；失败不伪报成功。 */
export function cleanupCrashDir(options: CrashCleanupOptions = {}): CrashCleanupResult {
  const maxAgeMs = options.maxAgeMs ?? CRASH_MAX_AGE_MS;
  const maxTotalBytes = options.maxTotalBytes ?? CRASH_SOFT_LIMIT_BYTES;
  const now = options.now ?? Date.now();

  let names: string[];
  try {
    names = readdirSync(crashDir(), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch {
    return { removed: 0, totalBytes: 0, overLimit: false };
  }

  const directory = crashDir();
  const entries: LogEntry[] = [];
  let totalBytes = 0;
  for (const name of names) {
    const file = path.join(directory, name);
    let stat;
    try {
      stat = statSync(file);
    } catch {
      continue;
    }
    entries.push({ name, file, size: stat.size, mtimeMs: stat.mtimeMs });
    totalBytes += stat.size;
  }

  let removed = 0;
  const retained: LogEntry[] = [];
  for (const entry of entries) {
    if (now - entry.mtimeMs > maxAgeMs) {
      if (removeFile(entry.file)) {
        removed += 1;
        totalBytes -= entry.size;
        continue;
      }
    }
    retained.push(entry);
  }

  if (totalBytes > maxTotalBytes) {
    retained.sort(
      (left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name),
    );
    for (const entry of retained) {
      if (totalBytes <= maxTotalBytes) break;
      if (removeFile(entry.file)) {
        removed += 1;
        totalBytes -= entry.size;
      }
    }
  }

  return { removed, totalBytes, overLimit: totalBytes > maxTotalBytes };
}

export interface KernelExitEvidence {
  timestamp: string;
  exitCode: number | null;
  signal: string | null;
  stderrTail: string;
}

/**
 * 覆盖式写 `kernel-exit-<key>.log`：只写时间、退出码/信号、stderr 字节数与 SHA-256 摘要，
 * 绝不写 stderr 原文。非法账号键抛错（fail-closed）。
 */
export function writeKernelExitEvidence(
  logsPath: string,
  accountKey: string | null,
  evidence: KernelExitEvidence,
): string {
  const key = requireAccountKey(accountKey);
  mkdirSync(logsPath, { recursive: true });
  const timestamp = TIMESTAMP_PATTERN.test(evidence.timestamp)
    ? evidence.timestamp
    : formatTimestamp(new Date());
  const exitCode =
    typeof evidence.exitCode === "number" && Number.isInteger(evidence.exitCode)
      ? String(evidence.exitCode)
      : "none";
  const signal =
    typeof evidence.signal === "string" && SIGNAL_PATTERN.test(evidence.signal)
      ? evidence.signal
      : "none";
  const tail = typeof evidence.stderrTail === "string" ? evidence.stderrTail : "";
  const bytes = Buffer.byteLength(tail, "utf8");
  const digest = createHash("sha256").update(tail, "utf8").digest("hex");
  const line =
    `${timestamp} ERROR main kernel.exit account_key=${key} exit_code=${exitCode}`
    + ` signal=${signal} stderr_tail_bytes=${bytes} stderr_tail_sha256=${digest}\n`;
  const file = path.join(logsPath, `kernel-exit-${key}.log`);
  writeFileSync(file, line, "utf8");
  return file;
}

/** 只扫描合法 `kernel-exit-<合法 key>.log` 文件名。 */
export function hasKernelExitEvidence(): boolean {
  try {
    return readdirSync(logsDir(), { withFileTypes: true }).some((entry) => {
      if (!entry.isFile()) return false;
      const match = KERNEL_EXIT_FILE_PATTERN.exec(entry.name);
      return match !== null && isLegalKey(match[1]);
    });
  } catch {
    return false;
  }
}

function cleanExitMarkerPath(): string {
  return path.join(tmpDir(), CLEAN_EXIT_MARKER_FILE);
}

/** 正常退出标记（tmp/）：下次启动消费；缺失且存在转储/退出证据即判定上次异常退出。 */
export function writeCleanExitMarker(): boolean {
  try {
    mkdirSync(tmpDir(), { recursive: true });
    writeFileSync(cleanExitMarkerPath(), `${formatTimestamp(new Date())}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}

export function consumeCleanExitMarker(): boolean {
  const file = cleanExitMarkerPath();
  try {
    if (!existsSync(file)) return false;
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}
