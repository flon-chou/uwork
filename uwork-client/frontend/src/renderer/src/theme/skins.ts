/**
 * 皮肤注册表（manifest 只存元数据；覆盖真源在 skins/<id>.css）。
 * 换肤白名单：表面族/描边/动作/选中/面级悬停/渐变/氛围；
 * 文字、状态色、图表色、几何不开放覆盖（对比度与语义稳定性 invariant）。
 */

import type { SolidOverrides } from "./solids";

export interface SkinManifest {
  id: string;
  name: string;
  /** ConfigProvider 种子（暗档喂校准量，算法派生回目标填充色） */
  seedPrimary: { light: string; dark: string };
  /** 设置页皮肤预览三色（底/主/点缀） */
  preview: { surface: string; primary: string; accent: string };
  /**
   * antd 种子实色覆盖（2026-11-23 审核轮）：与 skins/<id>.css 对同键的覆盖
   * 逐键相等（等值测试看守）；未覆盖键用默认皮肤基底。var() 不再喂种子。
   */
  solids?: { light: SolidOverrides; dark: SolidOverrides };
}

export const SKINS: SkinManifest[] = [
  {
    id: "default",
    name: "纸墨",
    seedPrimary: { light: "#0e6f5c", dark: "#3fae94" },
    preview: { surface: "#f3f0e9", primary: "#0e6f5c", accent: "#c2492f" },
  },
  {
    id: "dai",
    name: "黛山",
    seedPrimary: { light: "#2f5ce6", dark: "#3469ff" },
    preview: { surface: "#f2f4f8", primary: "#2f5ce6", accent: "#7c5cd6" },
    solids: {
      light: {
        bgContainer: "#ffffff",
        bgElevated: "#fdfdff",
        bgCanvas: "#f2f4f8",
        borderDefault: "#dfe3ea",
        borderSubtle: "#eceff3",
        actionPrimary: "#2f5ce6",
        actionPrimaryText: "#1e4bd0",
        actionPrimaryHover: "#1e4bd0",
        selectedFg: "#133db9",
        selectedBg: "rgba(47, 92, 230, 0.1)",
      },
      dark: {
        bgContainer: "#28304a",
        bgElevated: "#323b59",
        bgCanvas: "#1f2539",
        borderDefault: "#414a63",
        borderSubtle: "#2e3548",
        actionPrimary: "#2f5cdc",
        actionPrimaryText: "#9bb4ff",
        actionPrimaryHover: "#416ae8",
        selectedFg: "#9dbaff",
        selectedBg: "rgba(91, 140, 255, 0.2)",
      },
    },
  },
];

export const DEFAULT_SKIN_ID = "default";

export function skinById(id: string): SkinManifest {
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}

/** 皮肤覆盖白名单（CSS 键名，不含 --uw- 前缀；看守测试据此扫描 skins/*.css）。 */
export const SURFACE_TOKENS = [
  "bg-layout",
  "bg-elevated",
  "bg-container",
  "bg-sidebar",
  "bg-sunken",
  "bg-canvas",
  "bg-subtle",
  "bg-skeleton",
  "bg-shimmer",
  "border-default",
  "border-subtle",
  "border-strong",
  "action-primary",
  "action-primary-text",
  "action-primary-hover",
  "action-primary-active",
  "action-primary-soft",
  "action-ring",
  "action-gradient-primary",
  "action-disabled-bg",
  "selected-bg",
  "selected-fg",
  "selected-indicator",
  "selected-solid-bg",
  "selected-solid-fg",
  "hover-brand",
  "ambient-field",
  "gradient-hero",
  "gradient-text",
  "gradient-avatar-teal",
  "gradient-avatar-seal",
] as const;