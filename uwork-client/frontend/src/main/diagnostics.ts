/**
 * 主进程诊断装配（§12.5）：官方 crashReporter 崩溃转储落 crash/、启动清理、
 * 上次异常退出判定、进程级钩子与渲染层错误摘要 IPC。
 * 日志写入唯一走 logging.ts（configureMainLogging 由 index.ts 先行调用）。
 */

import { app, crashReporter, ipcMain } from "electron";
import { mkdirSync } from "node:fs";
import { crashDir } from "./paths";
import {
  cleanupCrashDir,
  cleanupLogsDir,
  consumeCleanExitMarker,
  hasKernelExitEvidence,
  writeCleanExitMarker,
} from "./log-cleanup";
import { mainLog } from "./logging";
import { errorNameOf } from "../shared/safe-error";
import { RENDERER_ERROR_CHANNEL, sanitizeRendererErrorReport } from "../shared/renderer-error";

export { sanitizeRendererErrorReport };

let installed = false;
let previousAbnormal = false;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

function safeToken(value: unknown): string {
  return typeof value === "string" && TOKEN_PATTERN.test(value) ? value : "unknown";
}

function safeExitCode(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function readLastCrashReport(): boolean {
  try {
    return crashReporter.getLastCrashReport() !== null;
  } catch {
    return false;
  }
}

function runStartupCleanup(): void {
  try {
    const logs = cleanupLogsDir();
    if (logs.removedFamilies.length > 0 || logs.overLimit) {
      mainLog("INFO", "main", "logs.cleanup", {
        removed_families: logs.removedFamilies.length,
        total_bytes: logs.totalBytes,
        over_limit: logs.overLimit,
      });
    }
  } catch {
    // 清理失败不阻塞启动
  }
  try {
    const crash = cleanupCrashDir();
    if (crash.removed > 0 || crash.overLimit) {
      mainLog("INFO", "main", "crash.cleanup", {
        removed: crash.removed,
        total_bytes: crash.totalBytes,
        over_limit: crash.overLimit,
      });
    }
  } catch {
    // 清理失败不阻塞启动
  }
}

/** 上次退出是否异常（正常退出标记缺失且存在崩溃转储或 kernel-exit 证据）。 */
export function wasPreviousExitAbnormal(): boolean {
  return previousAbnormal;
}

/** 装配主进程诊断；重复调用为幂等。 */
export function installMainDiagnostics(): void {
  if (installed) return;
  installed = true;

  try {
    mkdirSync(crashDir(), { recursive: true });
  } catch {
    // 目录创建失败不阻塞装配
  }
  try {
    app.setPath("crashDumps", crashDir());
  } catch {
    // 路径设置失败不阻塞装配
  }
  try {
    crashReporter.start({ uploadToServer: false });
  } catch {
    // 崩溃上报装配失败不阻塞启动
  }

  runStartupCleanup();

  const cleanExit = consumeCleanExitMarker();
  const crashReport = readLastCrashReport();
  const kernelExit = hasKernelExitEvidence();
  previousAbnormal = !cleanExit && (crashReport || kernelExit);
  if (previousAbnormal) {
    mainLog("WARN", "main", "app.previous_exit_abnormal", {
      crash_report: crashReport,
      kernel_exit: kernelExit,
    });
  }

  process.on("uncaughtException", (error) => {
    mainLog("ERROR", "main", "main.uncaught_exception", { error: errorNameOf(error) });
    app.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    mainLog("ERROR", "main", "main.unhandled_rejection", { error: errorNameOf(reason) });
  });
  app.on("render-process-gone", (_event, _webContents, details) => {
    mainLog("ERROR", "main", "renderer.process_gone", {
      reason: safeToken(details?.reason),
      exit_code: safeExitCode(details?.exitCode),
    });
  });
  app.on("child-process-gone", (_event, details) => {
    mainLog("ERROR", "main", "child.process_gone", {
      type: safeToken(details?.type),
      reason: safeToken(details?.reason),
      exit_code: safeExitCode(details?.exitCode),
    });
  });
  ipcMain.handle(RENDERER_ERROR_CHANNEL, (_event, raw: unknown) => {
    const report = sanitizeRendererErrorReport(raw);
    if (report === null) return;
    mainLog("ERROR", "main.renderer", "renderer.error", {
      error: report.error_name,
      ...(report.frame === null ? {} : { frame: report.frame }),
      route: report.route,
    });
  });
}

/** 正常退出：写 tmp/ 正常退出标记并记 INFO 行（同步写，调用后已落盘）。 */
export function markCleanExit(): void {
  writeCleanExitMarker();
  mainLog("INFO", "main", "app.exit");
}
