/**
 * 主进程系统图标装配：品牌标识（brand-icon）转为 Electron NativeImage，统一供托盘、
 * Dock/任务栏窗口图标与系统通知使用。1x/2x 双表示避免高分屏模糊。
 */

import { app, nativeImage } from "electron";
import type { NativeImage } from "electron";
import { brandTilePng, trayIconPng } from "./brand-icon";

function toDataUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString("base64")}`;
}

function multiScale(render: (size: number) => Buffer, baseSize: number): NativeImage {
  const image = nativeImage.createFromDataURL(toDataUrl(render(baseSize)));
  image.addRepresentation({
    scaleFactor: 2,
    dataURL: toDataUrl(render(baseSize * 2)),
  });
  return image;
}

export function trayIconImage(platform: NodeJS.Platform = process.platform): NativeImage {
  const image = multiScale((size) => trayIconPng(size, platform), 16);
  if (platform === "darwin") image.setTemplateImage(true);
  return image;
}

let cachedAppIcon: NativeImage | null = null;

/** 应用/窗口/通知图标：256pt 1x＋512px 2x，墨黑圆角底品牌标识。 */
export function appIconImage(): NativeImage {
  if (cachedAppIcon === null) {
    cachedAppIcon = multiScale(brandTilePng, 256);
  }
  return cachedAppIcon;
}

/** macOS 就绪后把 Dock 图标固定为品牌标识；其余平台的窗口图标走 BrowserWindow.icon。 */
export function installAppIcon(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "darwin") return;
  app.dock?.setIcon(appIconImage());
}
