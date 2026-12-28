/**
 * antd 种子实色单源（2026-11-23 审核轮修复；2026-12 主题库改为按主题登记）。
 *
 * 背景：theme.ts 曾把 var(--uw-*) 字符串直接喂给 antd 种子；antd 对部分种子会
 * 再做取色运算（FastColor 解析不了 var() 按黑算）。修法＝参与运算的种子一律
 * 喂可解析实色值；本模块是这些实色值的唯一 JS 侧声明处。
 *
 * 防漂移：THEME_SOLIDS 必须与 theme/tokens.css 有效值逐键相等（壁纸主题按主题覆盖块、
 * 其余按明度块），由 theme-solids.test.ts 断言。
 */

import type { ThemeId } from "../../../shared/appearance";

export type EffectiveBrightness = "light" | "dark";

/** antd 种子与对比度断言所需的实色键（--uw- 后缀同名）。 */
export interface SolidValues {
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  bgContainer: string;
  bgElevated: string;
  bgCanvas: string;
  bgMask: string;
  bgTooltip: string;
  borderDefault: string;
  borderSubtle: string;
  actionPrimary: string;
  actionPrimaryText: string;
  actionPrimaryHover: string;
  selectedFg: string;
  selectedBg: string;
  onPrimary: string;
}

/** 中性亮轴表面（默认浅色与亮明度壁纸主题共用）。 */
const LIGHT_SURFACES: Pick<
  SolidValues,
  "textPrimary" | "textSecondary" | "textTertiary" | "bgContainer" | "bgElevated" | "bgCanvas"
  | "bgMask" | "bgTooltip" | "borderDefault" | "borderSubtle"
> = {
  textPrimary: "#1A1F26",
  textSecondary: "#545D69",
  textTertiary: "#5E6773",
  bgContainer: "#F8F9FA",
  bgElevated: "#FFFFFF",
  bgCanvas: "#F0F3F6",
  bgMask: "rgba(12, 16, 22, 0.5)",
  bgTooltip: "rgba(26, 32, 40, 0.94)",
  borderDefault: "#D7DDE4",
  borderSubtle: "#E4E9EE",
};

/** 中性暗轴表面（默认深色与暗夜星河共用）。 */
const DARK_SURFACES: typeof LIGHT_SURFACES = {
  textPrimary: "#ECEFF3",
  textSecondary: "#B4BCC7",
  textTertiary: "#99A2AE",
  bgContainer: "#22262B",
  bgElevated: "#2B3036",
  bgCanvas: "#1A1D21",
  bgMask: "rgba(0, 0, 0, 0.62)",
  bgTooltip: "rgba(236, 239, 243, 0.94)",
  borderDefault: "#383F48",
  borderSubtle: "#2D333B",
};

/** 六主题实色（默认两套为瓷白/冷石墨底＋浅色湖青／深色雾青主色；壁纸主题表面共用对应明度中性板＋自有动作/选中族）。 */
export const THEME_SOLIDS: Record<ThemeId, SolidValues> = {
  light: {
    ...LIGHT_SURFACES,
    actionPrimary: "#0F766E",
    actionPrimaryText: "#0E6F67",
    actionPrimaryHover: "#115E59",
    selectedFg: "#115E59",
    selectedBg: "rgba(15, 118, 110, 0.09)",
    onPrimary: "#FFFFFF",
  },
  dark: {
    ...DARK_SURFACES,
    actionPrimary: "#63B3A8",
    actionPrimaryText: "#9DD6CF",
    actionPrimaryHover: "#7CC5BA",
    selectedFg: "#C3E7E1",
    selectedBg: "rgba(99, 179, 168, 0.17)",
    onPrimary: "#020806",
  },
  "forest-mist": {
    ...LIGHT_SURFACES,
    actionPrimary: "#4F6F5C",
    actionPrimaryText: "#3F5B4B",
    actionPrimaryHover: "#3F5B4B",
    selectedFg: "#2E4A3A",
    selectedBg: "rgba(79, 111, 92, 0.12)",
    onPrimary: "#FFFFFF",
  },
  "sea-sunset": {
    ...LIGHT_SURFACES,
    actionPrimary: "#9A6248",
    actionPrimaryText: "#8A563E",
    actionPrimaryHover: "#8A563E",
    selectedFg: "#7E4E38",
    selectedBg: "rgba(154, 98, 72, 0.12)",
    onPrimary: "#FFFFFF",
  },
  "mountain-breeze": {
    ...LIGHT_SURFACES,
    actionPrimary: "#4F6F8C",
    actionPrimaryText: "#3F5B74",
    actionPrimaryHover: "#3F5B74",
    selectedFg: "#344E66",
    selectedBg: "rgba(79, 111, 140, 0.12)",
    onPrimary: "#FFFFFF",
  },
  "night-galaxy": {
    ...DARK_SURFACES,
    actionPrimary: "#7E8CB8",
    actionPrimaryText: "#A9B4D8",
    actionPrimaryHover: "#8E9CC4",
    selectedFg: "#B8C2E0",
    selectedBg: "rgba(126, 140, 184, 0.18)",
    onPrimary: "#020806",
  },
};
