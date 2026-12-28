/**
 * 内置主题注册表（US-CLI-70 主题库，2026-12）：六个真实主题的唯一登记处。
 * `system` 不进注册表（只是默认明度的跟随逻辑）；壁纸主题各有固定主题色、固定明度
 * 与一张内置壁纸，不再派生浅色/深色版本。壁纸为随客户端打包的内置资产（禁远程 URL）。
 * 防漂移：accent 值与 theme/tokens.css 主题覆盖块逐键相等，测试守护。
 */

import forestMistWallpaper from "./assets/forest-mist.png";
import mountainBreezeWallpaper from "./assets/mountain-breeze.png";
import nightGalaxyWallpaper from "./assets/night-galaxy.png";
import seaSunsetWallpaper from "./assets/sea-sunset.png";
import type { EffectiveBrightness, ThemeId } from "../../../shared/appearance";

export type ThemeKind = "default" | "wallpaper";

export interface ThemeMeta {
  id: ThemeId;
  /** 展示名（外观页主题卡与账户菜单）。 */
  name: string;
  kind: ThemeKind;
  /** 固定明度：默认两套即亮/暗轴本身；壁纸主题钉死、忽略 OS 明暗。 */
  brightness: EffectiveBrightness;
  /** 主题色（动作/选中覆盖族种子；默认两套为浅色湖青／深色雾青主色）。 */
  accent: string;
  /** 壁纸资产 URL（vite 打包内置；默认两套为 null）。 */
  wallpaper: string | null;
}

export const THEMES: readonly ThemeMeta[] = [
  { id: "light", name: "浅色", kind: "default", brightness: "light", accent: "#0F766E", wallpaper: null },
  { id: "dark", name: "深色", kind: "default", brightness: "dark", accent: "#63B3A8", wallpaper: null },
  {
    id: "forest-mist", name: "林间晨雾", kind: "wallpaper", brightness: "light",
    accent: "#4F6F5C", wallpaper: forestMistWallpaper,
  },
  {
    id: "sea-sunset", name: "海边落日", kind: "wallpaper", brightness: "light",
    accent: "#9A6248", wallpaper: seaSunsetWallpaper,
  },
  {
    id: "mountain-breeze", name: "山野清风", kind: "wallpaper", brightness: "light",
    accent: "#4F6F8C", wallpaper: mountainBreezeWallpaper,
  },
  {
    id: "night-galaxy", name: "暗夜星河", kind: "wallpaper", brightness: "dark",
    accent: "#7E8CB8", wallpaper: nightGalaxyWallpaper,
  },
];

const THEME_INDEX = new Map<ThemeId, ThemeMeta>(THEMES.map((meta) => [meta.id, meta]));

/** 按 ID 取主题元数据（ID 恒在注册表内——ThemeId 值域即六主题）。 */
export function themeById(id: ThemeId): ThemeMeta {
  const meta = THEME_INDEX.get(id);
  if (meta === undefined) throw new Error(`未登记主题：${id}`);
  return meta;
}

/** 壁纸主题清单（外观页「壁纸主题」区，按登记顺序）。 */
export function wallpaperThemes(): ThemeMeta[] {
  return THEMES.filter((meta) => meta.kind === "wallpaper");
}

/** 默认主题清单（外观页「默认外观」区：浅色/深色两卡）。 */
export function defaultThemes(): ThemeMeta[] {
  return THEMES.filter((meta) => meta.kind === "default");
}
