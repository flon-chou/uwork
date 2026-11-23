/**
 * 外观主题单源（T-d07；US-CLI-70）：AntD ConfigProvider token 只在此定义一次，
 * 两主题（light/dark）取色矩阵显式登记并作对比度断言（WCAG AA ≥4.5，联 T-d09）。
 * 取色原则：正文与次级文本对容器/页面背景对比度 ≥4.5；色值十六进制（供亮度计算）。
 * 视觉真源在 theme/tokens.css（--uw-* 语义层）；本矩阵是默认皮肤「纸墨」的
 * antd 轴取值面，皮肤种子见 theme/skins.ts（换肤只改种子与 CSS 覆盖层）。
 */

import { theme } from "antd";
import { skinById } from "./theme/skins";

export type AppearanceMode = "light" | "dark" | "system";
export type EffectiveAppearance = "light" | "dark";

/** 取色矩阵（对比度断言的唯一取值面；正文/次级文本/容器背景/页面背景）。 */
export const APPEARANCE_TOKEN_MATRIX: Record<
  EffectiveAppearance,
  { colorText: string; colorTextSecondary: string; colorBgContainer: string; colorBgLayout: string }
> = {
  light: {
    colorText: "#262b26",
    colorTextSecondary: "#4c544e",
    colorBgContainer: "#fdfcf9",
    colorBgLayout: "#f3f0e9",
  },
  dark: {
    colorText: "#edeae2",
    colorTextSecondary: "#b9c0ba",
    colorBgContainer: "#1d2622",
    colorBgLayout: "#101512",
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

/** ConfigProvider 主题（token 单源：算法＋矩阵＋皮肤种子；AntD v6 默认 CSS 变量下发）。 */
export function themeForAppearance(appearance: EffectiveAppearance, skinId = "default") {
  const matrix = APPEARANCE_TOKEN_MATRIX[appearance];
  const skin = skinById(skinId);
  return {
    algorithm: appearance === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      ...matrix,
      colorPrimary: skin.seedPrimary[appearance],
      colorTextBase: matrix.colorText,
      colorBgContainer: "var(--uw-bg-container)",
      colorBgElevated: "var(--uw-bg-elevated)",
      colorBgLayout: "var(--uw-bg-canvas)",
      colorBgMask: "var(--uw-bg-mask)",
      colorBgSpotlight: "var(--uw-bg-tooltip)",
      colorBorder: "var(--uw-border-default)",
      colorBorderSecondary: "var(--uw-border-subtle)",
      colorLink: "var(--uw-action-primary-text)",
      colorLinkHover: "var(--uw-action-primary-hover)",
      colorSuccess: appearance === "dark" ? "#4ade80" : "#1a8a4a",
      colorWarning: appearance === "dark" ? "#fbbf24" : "#b97d10",
      colorError: appearance === "dark" ? "#f87171" : "#cf3f3f",
      colorInfo: appearance === "dark" ? "#38bdf8" : "#2b7ea1",
      boxShadowSecondary: "var(--uw-shadow-sm)",
      borderRadius: 8,
      borderRadiusLG: 12,
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif',
    },
    components: {
      Button: { fontWeight: 500 },
      Card: { borderRadiusLG: 12 },
      Menu: {
        itemSelectedBg: "var(--uw-selected-bg)",
        itemSelectedColor: "var(--uw-selected-fg)",
        itemHoverBg: "var(--uw-hover-bg)",
      },
      Segmented: {
        itemSelectedBg: "var(--uw-bg-container)",
        trackBg: "var(--uw-bg-subtle)",
      },
      Table: {
        headerBg: "var(--uw-bg-subtle)",
        rowHoverBg: "var(--uw-hover-bg)",
      },
      Tabs: { inkBarColor: "var(--uw-action-primary)" },
    },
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
