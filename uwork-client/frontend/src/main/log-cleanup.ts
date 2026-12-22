/**
 * kernel-exit 安全证据与正常退出标记（§12.10/§1.4）。
 * 崩溃目录清理由内核后台维护线程执行（uwork_kernel.platform.crash_cleanup），主进程不承担清理。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { logsDir, tmpDir } from "./paths";
import { formatTimestamp } from "./logging";
import { requireAccountKey } from "../shared/safe-ids";

const CLEAN_EXIT_MARKER_FILE = "clean-exit.marker";
const KERNEL_EXIT_FILE = "kernel-exit.log";
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2})$/;
const SIGNAL_PATTERN = /^[A-Z0-9]{1,16}$/;

export interface KernelExitEvidence {
  timestamp: string;
  exitCode: number | null;
  signal: string | null;
  stderrTail: string;
}

/**
 * 覆盖式写 `kernel-exit.log`：只写时间、账号键、退出码/信号、stderr 字节数与 SHA-256 摘要，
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
  const file = path.join(logsPath, KERNEL_EXIT_FILE);
  writeFileSync(file, line, "utf8");
  return file;
}

export function hasKernelExitEvidence(): boolean {
  return existsSync(path.join(logsDir(), KERNEL_EXIT_FILE));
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
