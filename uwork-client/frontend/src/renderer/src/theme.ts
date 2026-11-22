/**
 * 外观主题单源（T-d07；US-CLI-70）：AntD ConfigProvider token 只在此定义一次，
 * 两主题（light/dark）取色矩阵显式登记并作对比度断言（WCAG AA ≥4.5，联 T-d09）。
 * 取色原则：正文与次级文本对容器/页面背景对比度 ≥4.5；色值十六进制（供亮度计算）。
 */

import { theme } from "antd";

export type AppearanceMode = "light" | "dark" | "system";
export type EffectiveAppearance = "light" | "dark";

/** 取色矩阵（对比度断言的唯一取值面；正文/次级文本/容器背景/页面背景）。 */
export const APPEARANCE_TOKEN_MATRIX: Record<
  EffectiveAppearance,
  { colorText: string; colorTextSecondary: string; colorBgContainer: string; colorBgLayout: string }
> = {
  light: {
    colorText: "rgba(0, 0, 0, 0.88)",
    colorTextSecondary: "rgba(0, 0, 0, 0.65)",
    colorBgContainer: "#ffffff",
    colorBgLayout: "#f5f5f5",
  },
  dark: {
    colorText: "rgba(255, 255, 255, 0.92)",
    colorTextSecondary: "rgba(255, 255, 255, 0.72)",
    colorBgContainer: "#141414",
    colorBgLayout: "#000000",
  },
};

/** 相对亮度（WCAG）：rgba 十六进制/函数均可解析。 */
function parseChannel(token: string): { r: number; g: number; b: number; a: number } | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(token);
  if (hex !== null) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(token);
  if (rgba !== null) {
    return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] ? Number(rgba[4]) : 1 };
  }
  return null;
}

/** 半透明前景先与背景合成（简化 alpha 混合），再算对比度。 */
function composite(
  fg: { r: number; g: number; b: number; a: number },
  bg: { r: number; g: number; b: number; a: number },
) {
  const mix = (fc: number, bc: number) => Math.round(fg.a * fc + (1 - fg.a) * bc);
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b) };
}

function channelLuminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 对比度（fg/bg 支持十六进制与 rgba()；半透明先合成）。 */
export function contrastRatio(fg: string, bg: string): number {
  const fgC = parseChannel(fg);
  const bgC = parseChannel(bg);
  if (fgC === null || bgC === null) return 0;
  const fgSolid = fgC.a < 1 ? composite(fgC, bgC) : fgC;
  const l1 = channelLuminance(fgSolid);
  const l2 = channelLuminance(bgC);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** 跟随系统解析 OS 偏好：system → prefers-color-scheme；显式选择直落。 */
export function resolveAppearanceMode(mode: AppearanceMode, prefersDark: boolean): EffectiveAppearance {
  if (mode === "system") return prefersDark ? "dark" : "light";
  return mode;
}

/** ConfigProvider 主题（token 单源：算法＋矩阵显式色；AntD v6 默认 CSS 变量下发）。 */
export function themeForAppearance(appearance: EffectiveAppearance) {
  return {
    algorithm: appearance === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: APPEARANCE_TOKEN_MATRIX[appearance],
  };
}

/** 便捷：store mode + 当前媒体查询 → 有效主题。 */
export function effectiveAppearance(mode: AppearanceMode): EffectiveAppearance {
  const prefersDark =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false;
  return resolveAppearanceMode(mode, prefersDark);
}
