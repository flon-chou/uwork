/**
 * antd 种子实色单源（2026-11-23 审核轮修复）。
 *
 * 背景：theme.ts 曾把 var(--uw-*) 字符串直接喂给 antd 种子；antd 对部分种子会
 * 再做取色运算（FastColor 解析不了 var() 按黑算）——实测浅色档 colorLink 派生
 * 成 #000000、深色档 #030303，链接与 link 型按钮发黑。修法＝参与运算的种子一律
 * 喂可解析实色值；本模块是这些实色值的唯一 JS 侧声明处。
 *
 * 防漂移：默认皮肤值必须与 theme/tokens.css 逐键相等、皮肤覆盖值必须与
 * theme/skins/<id>.css 相等——由 theme/__tests__/theme-solids.test.ts 解析 CSS
 * 断言（等值测试），CSS 仍是视觉真源，本模块是 antd 轴镜像。
 */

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

/** 默认皮肤「纸墨」（theme/tokens.css 的 JS 镜像）。 */
export const BASE_SOLIDS: Record<EffectiveBrightness, SolidValues> = {
  light: {
    textPrimary: "#262b26",
    textSecondary: "#4c544e",
    textTertiary: "#67706a",
    bgContainer: "#fdfcf9",
    bgElevated: "#fffefa",
    bgCanvas: "#f3f0e9",
    bgMask: "rgba(20, 18, 12, 0.5)",
    bgTooltip: "rgba(24, 28, 25, 0.9)",
    borderDefault: "#ddd6c8",
    borderSubtle: "#e8e3d7",
    actionPrimary: "#0e6f5c",
    actionPrimaryText: "#0b5e4e",
    actionPrimaryHover: "#0a5a4a",
    selectedFg: "#084a3d",
    selectedBg: "rgba(14, 111, 92, 0.1)",
    onPrimary: "#ffffff",
  },
  dark: {
    textPrimary: "#edeae2",
    textSecondary: "#b9c0ba",
    textTertiary: "#939c96",
    bgContainer: "#1d2622",
    bgElevated: "#242f2a",
    bgCanvas: "#131a16",
    bgMask: "rgba(4, 8, 6, 0.62)",
    bgTooltip: "rgba(240, 238, 230, 0.94)",
    borderDefault: "#35403a",
    borderSubtle: "#26302b",
    actionPrimary: "#2f9d84",
    actionPrimaryText: "#6fd0b8",
    actionPrimaryHover: "#3fae94",
    selectedFg: "#8fdcc6",
    selectedBg: "rgba(63, 174, 148, 0.18)",
    onPrimary: "#08130f",
  },
};

/** 皮肤对实色键的稀疏覆盖（与 theme/skins/<id>.css 白名单覆盖逐键相等）。 */
export type SolidOverrides = Partial<Record<keyof SolidValues, string>>;

/** 解析生效实色：基底＋该明度下的皮肤覆盖（调用方传 skin.solids?.[appearance]）。 */
export function effectiveSolids(
  appearance: EffectiveBrightness,
  overrides: SolidOverrides = {},
): SolidValues {
  return { ...BASE_SOLIDS[appearance], ...overrides };
}
