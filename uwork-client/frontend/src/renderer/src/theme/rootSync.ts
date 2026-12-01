/**
 * 根属性同步（US-CLI-70 主题库）：主题门面唯一 DOM 写入点。
 * data-uw-brightness / data-uw-theme / color-scheme 三常量同步＋壁纸态
 * --uw-theme-wallpaper 与 data-uw-wallpaper 标记（切回默认主题一并移除——
 * 默认主题零壁纸痕迹，空态遮罩与大预览壁纸层随标记门控）。
 */

import type { ResolvedAppearance } from "../theme";
import type { AppearanceFontSize } from "../../../shared/appearance";

export function applyRootAppearance(resolved: ResolvedAppearance): void {
  const root = document.documentElement;
  root.dataset.uwBrightness = resolved.brightness;
  root.dataset.uwTheme = resolved.themeId;
  root.style.colorScheme = resolved.brightness;
  if (resolved.wallpaper === null) {
    root.style.removeProperty("--uw-theme-wallpaper");
    delete root.dataset.uwWallpaper;
  } else {
    root.style.setProperty("--uw-theme-wallpaper", `url("${resolved.wallpaper}")`);
    root.dataset.uwWallpaper = "on";
  }
}

/** 字体大小根标记（六轮反馈）：chat.css 依此在对话区作用域内重映射字号 token。 */
export function applyRootFontSize(size: AppearanceFontSize): void {
  document.documentElement.dataset.uwFontSize = size;
}
