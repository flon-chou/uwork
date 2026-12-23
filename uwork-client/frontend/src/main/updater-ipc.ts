/**
 * 更新器 electron 挂接（阶段 5 T-d08；M-2 真接安装链 2026-11-23）：策略层
 * （updater.ts）经 IPC 面向渲染层。下载落数据根 cache/；安装＝用户确认后
 * 退出进程并 detached 拉起已验签安装器（installer-launch.ts 平台分派——
 * 下载与安装均用户手动触发，2026-11-07 裁定）。退出前先优雅停内核（§11.8 协同）。
 * 检查时机＝启动延迟 30s＋每日（decideNextCheck）＋设置页手动入口。
 * 真机安装链路（签名/公证/更新服务）无授权环境——Q-6 记阻断；本挂接以本地 Fake feed
 * （UWORK_UPDATE_FEED env）驱动自动化，不冒称真机验证。
 */

import { app, BrowserWindow, ipcMain } from "electron";
import { updateStagingDir } from "./paths";
import { reservePath, releasePath } from "./local-data";
import { activeAccountId, supervisor } from "./auth";
import { deliverBackgroundEvent } from "./notifications";
import { launchInstaller } from "./installer-launch";
import { mainLog } from "./logging";
import {
  currentExitAccount,
  newExitRequestId,
  probeLocalState,
  requestExitSummary,
  runExitCheck,
} from "./app-lifecycle";
import {
  CURRENT_VERSION,
  STARTUP_DELAY_MS,
  UPDATE_CHANNEL,
  checkForUpdate,
  decideNextCheck,
  downloadAndVerify,
  reverifyPendingPackage,
  type CheckResult,
} from "./updater";

const VERSION_PATTERN = /^[A-Za-z0-9.+-]{1,32}$/;

function versionField(version: string | undefined): Record<string, string> {
  return typeof version === "string" && VERSION_PATTERN.test(version) ? { version } : {};
}

function logCheck(trigger: "schedule" | "manual", result: CheckResult): void {
  mainLog("INFO", "main", "updater.check", {
    trigger,
    status: result.status,
    ...(result.status === "available" ? versionField(result.version) : {}),
  });
}

function feedUrl(): string {
  return process.env.UWORK_UPDATE_FEED ?? "";
}

function stagingDir(): string {
  return updateStagingDir();
}

let lastCheck: number | null = null;
let pendingFile: string | null = null;
let pendingVersion: string | null = null;
/**
 * 主进程侧最近一次更新状态（US-CLI-56；§11.3）。
 *
 * 关于页离开再返回不得丢结果：检查/下载/就绪状态由主进程唯一持有，
 * 渲染层经 `updater:status` 读取，本页不再自持副本。
 */
let lastUpdateState: {
  status: string;
  version?: string;
  notes?: string;
  reason?: string;
  pending?: boolean;
} | null = null;

async function runCheck(): Promise<void> {
  if (!decideNextCheck(Date.now(), lastCheck)) return;
  lastCheck = Date.now();
  if (feedUrl() === "") return; // 无更新源配置：静默跳过（真机链路阻断期）
  const result = await checkForUpdate(feedUrl(), app.getVersion() || CURRENT_VERSION);
  logCheck("schedule", result);
  if (result.status === "available") {
    lastUpdateState = {
      status: "available",
      version: result.version,
      notes: result.notes,
      pending: false,
    };
    // 发现仅提示（渲染层 onEvent 消费：版本说明＋手动「下载并安装」入口）
    notifyRenderer("update-available", { version: result.version, notes: result.notes, channel: result.channel });
    deliverBackgroundEvent(activeAccountId(), {
      type: "capability_update",
      key: `app-update:available:${result.version}`,
      title: `应用更新 ${result.version} 可用`,
      body: "可在设置-关于中下载并安装更新。",
    });
  } else if (result.status === "up-to-date") {
    lastUpdateState = { status: "up-to-date" };
  }
}

function notifyRenderer(event: string, payload: Record<string, unknown>): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("updater:event", { event, payload });
  }
}

/** 启动延迟检查＋每日定时（§11.3 检查时机）。 */
export function scheduleUpdateChecks(): void {
  setTimeout(() => void runCheck(), STARTUP_DELAY_MS);
  setInterval(() => void runCheck(), 24 * 3600 * 1000);
}

export function registerUpdaterIpc(): void {
  // 手动检查（设置页「检查更新」入口）
  ipcMain.handle("updater:checkNow", async () => {
    lastCheck = null;
    if (feedUrl() === "") {
      logCheck("manual", { status: "silent-skip" });
      lastUpdateState = { status: "silent-skip" };
      return { status: "silent-skip" };
    }
    const result = await checkForUpdate(feedUrl(), app.getVersion() || CURRENT_VERSION);
    logCheck("manual", result);
    lastUpdateState = {
      status: result.status,
      ...versionField("version" in result ? result.version : undefined),
      ...(result.status === "available" ? { notes: result.notes, pending: false } : {}),
    };
    return result;
  });

  // 手动下载（验签失败拒装；诊断事件留痕 cache/）
  ipcMain.handle("updater:download", async () => {
    if (feedUrl() === "") {
      mainLog("INFO", "main", "updater.download", { status: "rejected" });
      lastUpdateState = { status: "rejected", version: "unknown", reason: "无更新源" };
      return { status: "rejected", version: "unknown", reason: "无更新源" };
    }
    const result = await downloadAndVerify(feedUrl(), stagingDir());
    if (result.status === "ready") {
      if (pendingFile !== null) releasePath(pendingFile);
      pendingFile = result.file;
      pendingVersion = result.version;
      reservePath(result.file);
      deliverBackgroundEvent(activeAccountId(), {
        type: "capability_update",
        key: `app-update:ready:${result.version}`,
        title: `应用更新 ${result.version} 已下载`,
        body: "更新包已通过校验，可在设置-关于中安装。",
      });
    } else {
      if (pendingFile !== null) releasePath(pendingFile);
      pendingFile = null;
      pendingVersion = null;
    }
    lastUpdateState = {
      status: result.status,
      ...versionField(result.version),
      pending: result.status === "ready",
      ...(result.status === "rejected" ? { reason: result.reason } : {}),
    };
    mainLog(result.status === "ready" ? "INFO" : "WARN", "main", "updater.download", {
      status: result.status,
      ...versionField(result.version),
    });
    return result;
  });

  // 安装确认（§11.3 安装形态）：先走统一退出检查（全部未保存文件＋内核运行态），
  // 再做安装前重验（签名/版本/摘要），确认后才停内核并拉起安装器；失败不退出、不先启动安装器。
  ipcMain.handle("updater:installConfirmed", async (event) => {
    if (pendingFile === null || pendingVersion === null) return { status: "no-pending" };
    const win = event?.sender !== undefined ? BrowserWindow.fromWebContents(event.sender) : null;
    const request = {
      request_id: newExitRequestId(),
      window_id: win?.id ?? -1,
      account_id: currentExitAccount(),
    };
    const confirmed = await runExitCheck({
      win,
      request,
      respond: (payload) => requestExitSummary(win, payload),
      probeKernel: () => probeLocalState((requestPath, init) => supervisor.request(requestPath, init)),
    });
    if (!confirmed) return { status: "canceled" };
    const reverified = await reverifyPendingPackage(feedUrl(), pendingFile, pendingVersion);
    if (!reverified.ok) {
      mainLog("WARN", "main", "updater.install_rejected");
      lastUpdateState = {
        ...(lastUpdateState ?? { status: "rejected" }),
        status: "rejected",
        reason: reverified.reason ?? "安装前重验失败",
      };
      return { status: "rejected", reason: reverified.reason ?? "安装前重验失败" };
    }
    const file = pendingFile;
    await supervisor.stop(); // §11.3/§11.8：确认后才优雅停内核
    const launch = launchInstaller(process.platform, file);
    if (!launch.ok) {
      // 拉起失败不退出应用（旧版保持可用，可重试）
      mainLog("WARN", "main", "updater.install_failed");
      return { status: "failed", reason: launch.reason ?? "安装器拉起失败" };
    }
    mainLog("INFO", "main", "updater.install_start");
    releasePath(file);
    pendingFile = null;
    pendingVersion = null;
    app.quit();
    return { status: "confirmed", file };
  });

  // 通道与当前版本展示（§11.3：设置页显示当前版本与通道）
  // 附最近一次更新状态：关于页离开再返回不丢结果（主进程唯一持有）
  ipcMain.handle("updater:status", () => ({
    version: app.getVersion() || CURRENT_VERSION,
    channel: UPDATE_CHANNEL,
    last: lastUpdateState,
  }));
}
