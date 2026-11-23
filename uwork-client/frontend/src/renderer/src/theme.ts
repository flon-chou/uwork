/**
 * 外观主题单源（T-d07；US-CLI-70）：AntD ConfigProvider token 只在此定义一次，
 * 两主题（light/dark）取色矩阵显式登记并作对比度断言（WCAG AA ≥4.5，联 T-d09）。
 * 取色原则：正文与次级文本对容器/页面背景对比度 ≥4.5；色值十六进制（供亮度计算）。
 * 视觉真源在 theme/tokens.css（--uw-* 语义层）；本矩阵是默认皮肤「纸墨」的
 * antd 轴取值面，皮肤种子见 theme/skins.ts（换肤只改种子与 CSS 覆盖层）。
 */

import { theme } from "antd";
import { skinById } from "./theme/skins";
import { effectiveSolids } from "./theme/solids";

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
    colorBgContainer: "#2b332a",
    colorBgLayout: "#232921",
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

/** 纸白／墨黑双常量：实底反白文字候选（按对主色的对比度择优，2026-11-23 修复）。 */
const SOLID_TEXT_PAPER = "#ffffff";
const SOLID_TEXT_INK = "#08130f";

/**
 * 实底（主色底）文字色：在纸白与墨黑间取对 seed 主色对比度更高者。
 * 背景：暗档黛青/亮蓝主色较亮，白字对比不足 4.5（如 #3fae94 白字仅 2.7），
 * 与自绘按钮的墨字语言（--uw-text-on-primary）对齐；亮蓝皮肤（#3469ff）则
 * 白字更高——按对比度择优，四种组合全部 ≥4.5（等值测试看守）。
 */
export function solidTextOnPrimary(primary: string): string {
  const paper = contrastRatio(SOLID_TEXT_PAPER, primary);
  const ink = contrastRatio(SOLID_TEXT_INK, primary);
  return paper >= ink ? SOLID_TEXT_PAPER : SOLID_TEXT_INK;
}

/**
 * ConfigProvider 主题（token 单源：算法＋实色种子＋皮肤；AntD v6 默认 CSS 变量下发）。
 *
 * 2026-11-23 修复：种子不再喂 var(--uw-*)——antd 会对部分种子做取色运算
 * （FastColor 解析失败按黑算，实测 colorLink 派生 #000000/#030303、
 * colorSplit rgba(0,0,0,0.01)）；参与运算的种子一律喂 theme/solids.ts 实色
 * （与 tokens.css/skins/*.css 逐键相等，等值测试看守）。var() 只保留给
 * antd 原样透传不参与运算的别名（阴影/组件层桥接）。
 */
export function themeForAppearance(appearance: EffectiveAppearance, skinId = "default") {
  const skin = skinById(skinId);
  const solids = effectiveSolids(appearance, skin.solids?.[appearance]);
  const primary = skin.seedPrimary[appearance];
  return {
    algorithm: appearance === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: primary,
      colorText: solids.textPrimary,
      colorTextSecondary: solids.textSecondary,
      colorTextBase: solids.textPrimary,
      colorTextLightSolid: solidTextOnPrimary(primary),
      colorBgContainer: solids.bgContainer,
      colorBgElevated: solids.bgElevated,
      colorBgLayout: solids.bgCanvas,
      colorBgMask: solids.bgMask,
      colorBgSpotlight: solids.bgTooltip,
      colorBorder: solids.borderDefault,
      colorBorderSecondary: solids.borderSubtle,
      colorLink: solids.actionPrimaryText,
      colorLinkHover: solids.actionPrimaryHover,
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
