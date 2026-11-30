import { BrowserWindow, ipcMain } from "electron";

/** 窗口态 IPC：全屏判定走官方 isFullScreen 查询＋enter/leave-full-screen 事件桥。
 * 渲染层不得用 outerWidth/availWidth 启发式（macOS 全屏下 Chromium 工作区口径不稳，会误判）。 */

export function registerWindowIpc(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.handle("window:isFullScreen", () => getMainWindow()?.isFullScreen() ?? false);
}

/** 主窗口创建后挂接官方全屏事件，向渲染层推送状态变化。 */
export function attachFullscreenBridge(win: BrowserWindow): void {
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send("window:fullscreen-changed", win.isFullScreen());
  };
  win.on("enter-full-screen", send);
  win.on("leave-full-screen", send);
}
