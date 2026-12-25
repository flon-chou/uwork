import {BrowserWindow} from "electron";
import { appIconImage } from "./app-icon";

/**
 * 人机验证受控窗口（T12；§3.6）：Electron file 页面不承载验证——本模块打开所属栈托管的
 * 受控 HTTPS 验证页（GET /api/v1/auth/human-verification）于独立窗口，页面完成校验后由
 * 渲染层经 window.uworkHumanVerification 桥回传证明 token；窗口加载源限定为所属栈地址，
 * 桥接面只含验证回传/取消，不含任何账号操作，窗口无账号凭据。
 */

let pendingResolve: ((token: string | null) => void) | null = null;
let activeWindow: BrowserWindow | null = null;

/** 所属栈地址（与内核转发同源口径：UWORK_SERVER_URL）。 */
function serverOrigin(): string {
  return process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
}

/** 受控验证窗口（返回证明 token；用户关闭/取消返回 null）。 */
export function openHumanVerificationWindow(): Promise<string | null> {
  if (activeWindow) {
    return Promise.resolve(null); // 单实例：重复发起以现有窗口为准
  }
  pendingResolve = null;
  const win = new BrowserWindow({
    width: 420,
    height: 560,
    title: "UWork 人机验证",
    ...(process.platform === "darwin" ? {} : { icon: appIconImage() }),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // 受控页为所属栈 HTTPS 源；不加载 file 页面（§3.6）
    },
  });
  activeWindow = win;
  return new Promise<string | null>((resolve) => {
    pendingResolve = resolve;
    // 只允许所属栈源导航；导航到其他源即视为取消并关窗
    win.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(serverOrigin())) {
        event.preventDefault();
        finish(null, win);
      }
    });
    win.on("closed", () => {
      if (activeWindow === win) {
        activeWindow = null;
        finish(null, win);
      }
    });
    void win.loadURL(serverOrigin() + "/api/v1/auth/human-verification");
  });
}

/** 渲染层回传证明（受控页经桥调用；只进匹配的待处理请求）。 */
export function submitHumanVerificationToken(token: string): boolean {
  if (!pendingResolve) {
    return false; // 无待处理请求：回传不入队
  }
  const resolve = pendingResolve;
  pendingResolve = null;
  resolve(token);
  if (activeWindow) {
    activeWindow.close();
  }
  return true;
}

export function cancelHumanVerification(): void {
  if (activeWindow) {
    activeWindow.close();
  }
}

function finish(token: string | null, win: BrowserWindow): void {
  if (pendingResolve) {
    const resolve = pendingResolve;
    pendingResolve = null;
    resolve(token);
  }
  if (activeWindow === win) {
    activeWindow = null;
  }
}
