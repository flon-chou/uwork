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
import path from "node:path";
import { dataRoot } from "./paths";
import { supervisor } from "./auth";
import { launchInstaller } from "./installer-launch";
import {
  CURRENT_VERSION,
  STARTUP_DELAY_MS,
  UPDATE_CHANNEL,
  checkForUpdate,
  decideNextCheck,
  downloadAndVerify,
} from "./updater";

function feedUrl(): string {
  return process.env.UWORK_UPDATE_FEED ?? "";
}

function cacheDir(): string {
  return path.join(dataRoot(), "cache");
}

let lastCheck: number | null = null;
let pendingFile: string | null = null;

async function runCheck(): Promise<void> {
  if (!decideNextCheck(Date.now(), lastCheck)) return;
  lastCheck = Date.now();
  if (feedUrl() === "") return; // 无更新源配置：静默跳过（真机链路阻断期）
  const result = await checkForUpdate(feedUrl(), app.getVersion() || CURRENT_VERSION);
  if (result.status === "available") {
    // 发现仅提示（渲染层 onEvent 消费：版本说明＋手动「下载并安装」入口）
    notifyRenderer("update-available", { version: result.version, notes: result.notes, channel: result.channel });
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
    if (feedUrl() === "") return { status: "silent-skip" };
    return checkForUpdate(feedUrl(), app.getVersion() || CURRENT_VERSION);
  });

  // 手动下载（验签失败拒装；诊断事件留痕 cache/）
  ipcMain.handle("updater:download", async () => {
    if (feedUrl() === "") return { status: "rejected", version: "unknown", reason: "无更新源" };
    const result = await downloadAndVerify(feedUrl(), cacheDir());
    if (result.status === "ready") pendingFile = result.file;
    return result;
  });

  // 安装确认（§11.3 安装形态：退出进程并拉起已验签安装器；退出前优雅停内核）
  ipcMain.handle("updater:installConfirmed", async () => {
    if (pendingFile === null) return { status: "no-pending" };
    const launch = launchInstaller(process.platform, pendingFile);
    if (!launch.ok) {
      // 拉起失败不退出应用（旧版保持可用，可重试）
      return { status: "failed", reason: launch.reason ?? "安装器拉起失败" };
    }
    await supervisor.stop(); // §11.3/§11.8：安装退出前先优雅停内核
    app.quit();
    return { status: "confirmed", file: pendingFile };
  });

  // 通道与当前版本展示（§11.3：设置页显示当前版本与通道）
  ipcMain.handle("updater:status", () => ({
    version: app.getVersion() || CURRENT_VERSION,
    channel: UPDATE_CHANNEL,
  }));
}
