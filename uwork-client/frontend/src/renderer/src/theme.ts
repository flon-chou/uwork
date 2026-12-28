/**
 * 主题单源（US-CLI-70 主题库）：antd XProvider token 只在此定义一次。
 * 解析链＝selection → ResolvedAppearance{selection, themeId, brightness, wallpaper}
 * → themeForAppearance（THEME_SOLIDS[themeId]）。视觉真源在 theme/tokens.css；
 * theme/registry.ts 是主题元数据唯一登记处；共享值域在 shared/appearance.ts。
 */

import { theme } from "antd";
import {
  type AppearanceSelection,
  type EffectiveBrightness,
  type ThemeId,
} from "../../shared/appearance";
import { THEME_SOLIDS } from "./theme/solids";
import { themeById } from "./theme/registry";

/** 外观解析结果（渲染层唯一消费形态；store/CSS 轴/antd token 均由此派生）。 */
export interface ResolvedAppearance {
  selection: AppearanceSelection;
  themeId: ThemeId;
  brightness: EffectiveBrightness;
  /** 壁纸资产 URL；默认主题与 system 为 null（无壁纸）。 */
  wallpaper: string | null;
}

/** 选择 → 解析结果：system 只落默认浅/深；壁纸主题固定明度、忽略 OS 明暗。 */
export function resolveAppearance(
  selection: AppearanceSelection,
  prefersDark: boolean,
): ResolvedAppearance {
  const themeId: ThemeId = selection === "system" ? (prefersDark ? "dark" : "light") : selection;
  return {
    selection,
    themeId,
    brightness: themeById(themeId).brightness,
    wallpaper: themeById(themeId).wallpaper,
  };
}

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

/** 纸白／墨黑双常量：实底反白文字候选（按对主色的对比度择优，2026-11-23 修复）。 */
const SOLID_TEXT_PAPER = "#ffffff";
const SOLID_TEXT_INK = "#020806";

/**
 * 实底（主色底）文字色：在纸白与墨黑间取对主色对比度更高者。
 */
export function solidTextOnPrimary(primary: string): string {
  const paper = contrastRatio(SOLID_TEXT_PAPER, primary);
  const ink = contrastRatio(SOLID_TEXT_INK, primary);
  return paper >= ink ? SOLID_TEXT_PAPER : SOLID_TEXT_INK;
}

/**
 * XProvider 主题（算法＋实色种子；AntD v6 默认 CSS 变量下发）。
 * 参与取色运算的种子一律喂 theme/solids.ts 实色，var() 只用于原样透传的组件层桥接。
 */
export function themeForAppearance(resolved: ResolvedAppearance) {
  const solids = THEME_SOLIDS[resolved.themeId];
  const primary = solids.actionPrimary;
  return {
    algorithm: resolved.brightness === "dark" ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: primary,
      colorPrimaryHover: solids.actionPrimaryHover,
      colorText: solids.textPrimary,
      colorTextSecondary: solids.textSecondary,
      colorTextDescription: solids.textSecondary,
      colorTextTertiary: solids.textTertiary,
      colorTextQuaternary: solids.textTertiary,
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
      colorSuccess: resolved.brightness === "dark" ? "#4ade80" : "#137540",
      colorWarning: resolved.brightness === "dark" ? "#fbbf24" : "#8f5d00",
      colorError: resolved.brightness === "dark" ? "#fca5a5" : "#b3261e",
      colorInfo: resolved.brightness === "dark" ? "#60c5fa" : "#1b5f7d",
      boxShadowSecondary: "var(--uw-shadow-sm)",
      controlOutline: "0 0 0 2px var(--uw-action-ring)",
      borderRadius: 6,
      borderRadiusLG: 10,
      controlHeightLG: 36,
      controlHeightSM: 24,
      fontFamily:
        '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif',
    },
    components: {
      Button: {
        fontWeight: 500,
        primaryShadow: "var(--uw-shadow-xs)",
        defaultShadow: "none",
        dangerShadow: "none",
        defaultBg: "var(--uw-bg-elevated)",
      },
      Card: { borderRadiusLG: 10 },
      Input: { hoverBorderColor: "var(--uw-border-strong)" },
      Select: {
        optionSelectedBg: "var(--uw-selected-bg)",
        optionSelectedColor: "var(--uw-selected-fg)",
      },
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
      Tree: {
        nodeSelectedBg: "var(--uw-selected-bg)",
        nodeSelectedColor: "var(--uw-selected-fg)",
        nodeHoverBg: "var(--uw-hover-bg)",
      },
      Tabs: { inkBarColor: "var(--uw-action-primary)" },
    },
  };
}
