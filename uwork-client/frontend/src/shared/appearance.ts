/**
 * 外观共享契约（US-CLI-70 主题库，2026-12 轮）：主进程与渲染层共享的外观类型、
 * 选择值域、明度映射与解析函数。纯类型与纯函数——禁导入 React、Electron、CSS
 * 或图片资产（本模块是设置载体 schema v2 与主题解析的唯一共享真源）。
 *
 * 口径（终裁）：默认外观只有浅色/深色两套纯中性灰；`system` 只是默认明度的
 * 跟随逻辑，不是主题包；另有四款内置壁纸主题（固定主题色＋固定明度＋壁纸），
 * 不再派生浅色/深色版本。切换语义＝选哪个立即应用哪个，不记忆上次偏好。
 */

export const APPEARANCE_SELECTIONS = [
  "light",
  "dark",
  "system",
  "forest-mist",
  "sea-sunset",
  "mountain-breeze",
  "night-galaxy",
] as const;

export type AppearanceSelection = typeof APPEARANCE_SELECTIONS[number];

/** 有效明度（默认两套 + 壁纸主题各自的固定明度）。 */
export type EffectiveBrightness = "light" | "dark";

/** 主题 ID 值域＝选择值域去掉 `system`（system 只是跟随逻辑，不进主题注册表）。 */
export type ThemeId = Exclude<AppearanceSelection, "system">;

export const DEFAULT_APPEARANCE_SELECTION: AppearanceSelection = "system";

/** 各主题固定明度；壁纸主题忽略 OS 明暗，`light`/`dark` 即默认两套。 */
export const THEME_BRIGHTNESS: Record<ThemeId, EffectiveBrightness> = {
  light: "light",
  dark: "dark",
  "forest-mist": "light",
  "sea-sunset": "light",
  "mountain-breeze": "light",
  "night-galaxy": "dark",
};

const APPEARANCE_SELECTION_SET = new Set<string>(APPEARANCE_SELECTIONS);

/** 值域守卫：设置迁移与恢复路径用它拒绝非法选择值。 */
export function isAppearanceSelection(value: unknown): value is AppearanceSelection {
  return typeof value === "string" && APPEARANCE_SELECTION_SET.has(value);
}

/** 字体大小三档（2026-12-02 六轮反馈；仅对话区缩放，界面其余字号不动）。 */
export const APPEARANCE_FONT_SIZES = ["small", "standard", "large"] as const;

export type AppearanceFontSize = typeof APPEARANCE_FONT_SIZES[number];

export const DEFAULT_APPEARANCE_FONT_SIZE: AppearanceFontSize = "standard";

const APPEARANCE_FONT_SIZE_SET = new Set<string>(APPEARANCE_FONT_SIZES);

/** 值域守卫：设置读取与恢复路径用它拒绝非法字号值。 */
export function isAppearanceFontSize(value: unknown): value is AppearanceFontSize {
  return typeof value === "string" && APPEARANCE_FONT_SIZE_SET.has(value);
}

/**
 * 选择 → 有效明度：
 * - `system` 跟随 OS（prefersDark）；
 * - 其余按 THEME_BRIGHTNESS 固定值，壁纸主题忽略 OS 明暗。
 */
export function resolveAppearanceBrightness(
  selection: AppearanceSelection,
  prefersDark: boolean,
): EffectiveBrightness {
  if (selection === "system") return prefersDark ? "dark" : "light";
  return THEME_BRIGHTNESS[selection];
}
