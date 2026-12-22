/**
 * 主进程唯一文件日志（§12.5/§12.8/§12.10）：写 `logsDir()/main.log`，5MB×3 轮转。
 * 字段值只接受 string | number | boolean；对象/Error/数组一律丢弃，绝不 String() 落盘。
 * 同步写无需 flush API；写失败降级 stderr 且不抛。
 */

import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { logsDir } from "./paths";

export type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";
export type LogScalar = string | number | boolean;
export type LogFields = Record<string, LogScalar | null | undefined>;

export const MAIN_LOG_MAX_BYTES = 5 * 1024 * 1024;
export const MAIN_LOG_BACKUPS = 3;

export interface MainLogOptions {
  maxBytes?: number;
  backups?: number;
}

export interface RotationOptions {
  maxBytes?: number;
  backups?: number;
}

const LEVEL_RANK: Record<LogLevel, number> = {
  DEBUG: 0,
  INFO: 1,
  WARN: 2,
  ERROR: 3,
};

const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const LOGGER_PATTERN = /^[A-Za-z][A-Za-z0-9_.]*$/;

let rotation: Required<RotationOptions> = {
  maxBytes: MAIN_LOG_MAX_BYTES,
  backups: MAIN_LOG_BACKUPS,
};

function parseLevel(raw: string | undefined): { level: LogLevel; invalid: boolean } {
  if (raw === undefined || raw.trim() === "") return { level: "INFO", invalid: false };
  const normalized = raw.trim().toUpperCase();
  if (
    normalized === "DEBUG"
    || normalized === "INFO"
    || normalized === "WARN"
    || normalized === "ERROR"
  ) {
    return { level: normalized, invalid: false };
  }
  return { level: "INFO", invalid: true };
}

/** 解析日志级别开关：大小写不敏感，未设或非法值一律回落 INFO。 */
export function parseLogLevel(raw: string | undefined): LogLevel {
  return parseLevel(raw).level;
}

/** 当前生效级别（主进程解析后同时透传给内核 spawn）。 */
export function resolvedLogLevel(): LogLevel {
  return parseLogLevel(process.env.UWORK_LOG_LEVEL);
}

/** 安全标量：只接受 string | number | boolean，其余返回 null（不 String()）。 */
export function formatScalar(value: unknown): string | null {
  if (typeof value === "string") {
    if (value === "") return '""';
    if (/[\s"\\]/.test(value)) return JSON.stringify(value);
    return value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "boolean") return value ? "true" : "false";
  return null;
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, "0");
}

/** ISO-8601 到毫秒、带本地时区偏移（§12.8）。 */
export function formatTimestamp(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `.${pad(date.getMilliseconds(), 3)}`
    + `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

function sanitizeEvent(event: string): string {
  const value = typeof event === "string" ? event : "";
  const single = value.replace(/[\r\n]+/g, " ").trim();
  return single === "" ? "unknown_event" : single;
}

function sanitizeLogger(logger: string): string {
  return typeof logger === "string" && LOGGER_PATTERN.test(logger) ? logger : "main";
}

/** 端侧行语法：`<时间> <LEVEL> <logger> <事件短语>[ k=v]...`（§12.8）。 */
export function formatLogLine(
  level: LogLevel,
  logger: string,
  event: string,
  fields: LogFields = {},
  date: Date = new Date(),
): string {
  const parts = [formatTimestamp(date), level, sanitizeLogger(logger), sanitizeEvent(event)];
  for (const [key, value] of Object.entries(fields)) {
    if (!FIELD_KEY_PATTERN.test(key)) continue;
    const rendered = formatScalar(value);
    if (rendered === null) continue;
    parts.push(`${key}=${rendered}`);
  }
  return parts.join(" ");
}

/**
 * 写前判大小轮转：当前文件 + 本次写入将超阈值时 `.1→.2→.3` 依次让位，
 * 仅保留最近 `backups` 份备份（默认 5MB×3）。
 */
export function rotateIfNeeded(
  filePath: string,
  incomingBytes = 0,
  options: RotationOptions = {},
): boolean {
  const maxBytes = options.maxBytes ?? MAIN_LOG_MAX_BYTES;
  const backups = options.backups ?? MAIN_LOG_BACKUPS;
  let size = 0;
  try {
    size = statSync(filePath).size;
  } catch {
    return false;
  }
  if (size === 0 || size + incomingBytes <= maxBytes) return false;
  try {
    if (backups <= 0) {
      rmSync(filePath, { force: true });
      return true;
    }
    rmSync(`${filePath}.${backups}`, { force: true });
    for (let index = backups - 1; index >= 1; index -= 1) {
      const from = `${filePath}.${index}`;
      const to = `${filePath}.${index + 1}`;
      if (existsSync(from)) renameSync(from, to);
    }
    renameSync(filePath, `${filePath}.1`);
    return true;
  } catch {
    return false;
  }
}

/**
 * 装配主进程日志：解析并校验 UWORK_LOG_LEVEL（非法只记固定事件与长度，不回显原值），
 * 并允许注入轮转阈值（默认 5MB×3）。
 */
export function configureMainLogging(options: MainLogOptions = {}): LogLevel {
  rotation = {
    maxBytes: options.maxBytes ?? MAIN_LOG_MAX_BYTES,
    backups: options.backups ?? MAIN_LOG_BACKUPS,
  };
  const parsed = parseLevel(process.env.UWORK_LOG_LEVEL);
  if (parsed.invalid) {
    mainLog("WARN", "main", "log.level_invalid", {
      raw_length: process.env.UWORK_LOG_LEVEL?.length ?? 0,
    });
  }
  return parsed.level;
}

/** 写一行主进程日志；低于当前级别则丢弃，写失败降级 stderr 且不抛。 */
export function mainLog(
  level: LogLevel,
  logger: string,
  event: string,
  fields: LogFields = {},
): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[resolvedLogLevel()]) return;
  const line = formatLogLine(level, logger, event, fields);
  try {
    const dir = logsDir();
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "main.log");
    rotateIfNeeded(file, Buffer.byteLength(line, "utf8") + 1, rotation);
    appendFileSync(file, `${line}\n`, "utf8");
  } catch {
    try {
      process.stderr.write(`${line}\n`);
    } catch {
      // stderr 也写不了时静默丢弃：日志不得影响业务
    }
  }
}
