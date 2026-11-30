// 设计 token 单源（console-ui.md §3/§4）：种子色经官方 @ant-design/colors generate() 派生色阶；
// 中性表面/边框用 graphite 预设显式 map token（浅/深两套，§3.4）；组件级 override 见 components。
// 深色 algorithm 用官方 darkAlgorithm（同种子派生，不手工反色，§3.5）。

import {generate} from '@ant-design/colors';
import type {ThemeConfig} from 'antd';
import {theme} from 'antd';
import type {MapToken, MappingAlgorithm} from 'antd/es/theme/interface';
import type {UiPreset} from './presets';
import {deepSeaGraphite} from './presets';

/** graphite 中性预设（§3.4 显式 map token；浅/深两套）。 */
export const graphiteNeutral = {
  light: {
    colorBgLayout: '#F6F7F9',
    colorBgContainer: '#FFFFFF',
    colorBgElevated: '#FFFFFF',
    colorBorder: '#E4E7EC',
    colorBorderSecondary: '#EEF1F4',
    colorSplit: '#EEF1F4',
    colorFillAlter: '#F9FAFB',
    colorFillTertiary: '#F2F4F7',
    colorFillSecondary: '#E4E7EC',
    colorText: '#101828',
    colorTextSecondary: '#475467',
    colorTextTertiary: '#667085',
    colorTextQuaternary: '#98A2B3',
    // placeholder 与 Tertiary 同源，浅色 4.97 ≥ AA（O8；§4.1）
    colorTextPlaceholder: '#667085',
    colorTextLightSolid: '#FFFFFF',
    colorBgMask: 'rgba(16, 24, 40, 0.45)',
  },
  dark: {
    colorBgLayout: '#0B0E14',
    colorBgContainer: '#12161F',
    colorBgElevated: '#1A1F2B',
    colorBorder: '#2A3140',
    colorBorderSecondary: '#232838',
    colorSplit: '#232838',
    colorFillAlter: '#161B26',
    colorFillTertiary: '#1A1F2B',
    colorFillSecondary: '#232838',
    colorText: '#E6E9EF',
    colorTextSecondary: '#A0A8B8',
    colorTextTertiary: '#8A92A6',
    colorTextQuaternary: '#565E70',
    // placeholder 与 Tertiary 同源，深色 ≥ AA（O8；§4.1）
    colorTextPlaceholder: '#8A92A6',
    colorTextLightSolid: '#FFFFFF',
    colorBgMask: 'rgba(0, 0, 0, 0.55)',
  },
} as const;

/** 浅色种子 token（defaultAlgorithm；色阶由 generate 派生，中性走 graphite，§3.1/§3.4）。 */
export function buildLightTokens(preset: UiPreset = deepSeaGraphite): ThemeConfig['token'] {
  return {
    colorPrimary: preset.primarySeed,
    colorSuccess: preset.successSeed,
    colorWarning: preset.warningSeed,
    colorError: preset.errorSeed,
    colorInfo: preset.primarySeed,
    colorTextBase: graphiteNeutral.light.colorText,
    colorBgBase: graphiteNeutral.light.colorBgContainer,
    borderRadius: preset.radius,
    borderRadiusLG: preset.radius + 2,
    borderRadiusSM: preset.radius - 2,
    fontSize: 14,
    controlHeight: 32,
    boxShadowTertiary: '0 1px 2px rgba(31,79,166,0.04), 0 2px 6px rgba(16,24,40,0.06)',
    ...graphiteNeutral.light,
  };
}

/** 深色种子 token（darkAlgorithm 同种子派生；中性走 graphite-dark，§3.5）。 */
export function buildDarkTokens(preset: UiPreset = deepSeaGraphite): ThemeConfig['token'] {
  const darkPalette = deriveDarkPalette(preset);
  return {
    colorPrimary: preset.primarySeed,
    colorSuccess: preset.successSeed,
    colorWarning: preset.warningSeed,
    colorError: preset.errorSeed,
    colorInfo: preset.primarySeed,
    colorLink: darkPalette[8],
    colorPrimaryText: darkPalette[8],
    colorTextBase: graphiteNeutral.dark.colorText,
    colorBgBase: graphiteNeutral.dark.colorBgLayout,
    borderRadius: preset.radius,
    borderRadiusLG: preset.radius + 2,
    borderRadiusSM: preset.radius - 2,
    fontSize: 14,
    controlHeight: 32,
    boxShadowTertiary: '0 1px 2px rgba(0,0,0,0.28), 0 4px 12px rgba(31,79,166,0.10)',
    ...graphiteNeutral.dark,
  };
}

/** 官方暗色板（同种子 generate(dark) 派生）：AntD darkAlgorithm 下 colorPrimaryText/ColorPrimaryBg
 * 与设计量测的暗色 Menu 配对不同源，暗色 Menu 选中对取官方暗色板 Bg[0]/Text[8]（§3.5/§3.7）。 */
export function deriveDarkPalette(preset: UiPreset = deepSeaGraphite): string[] {
  return generate(preset.primarySeed, {theme: 'dark'});
}

/**
 * 组件级 override（§3.7 关键裁定）：AntD Menu 默认选中文字 colorPrimary 配 colorPrimaryBg
 * 浅色仅 3.27:1 不达 AA——浅色 override 为 colorPrimaryActive（5.44，getDesignToken 派生）；
 * 深色默认对（darkAlgorithm 派生）同不达 AA——深色选中文字取官方暗色板 Text[8]（#85a3c6），
 * 配选中底色 controlItemBgActive（#172640）实测 5.80:1。
 * AntD 6 的 Menu 一律走 ant-menu-light 变体（darkItem* 系列已废弃且不生效），两主题同用
 * itemSelectedColor/itemSelectedBg。
 */
export function buildComponents(dark: boolean, derived: Record<string, string>, preset: UiPreset = deepSeaGraphite): ThemeConfig['components'] {
  const darkPalette = dark ? deriveDarkPalette(preset) : [];
  return {
    Menu: dark
      ? {itemSelectedColor: darkPalette[8], itemSelectedBg: derived.controlItemBgActive}
      : {itemSelectedColor: derived.colorPrimaryActive, itemSelectedBg: derived.colorPrimaryBg},
    Tabs: {
      itemSelectedColor: dark ? darkPalette[9] : derived.colorPrimaryActive,
    },
    Segmented: {
      itemSelectedColor: dark ? darkPalette[9] : derived.colorPrimaryActive,
      itemSelectedBg: dark ? darkPalette[0] : derived.colorPrimaryBg,
    },
    Layout: {
      siderBg: graphiteNeutral[dark ? 'dark' : 'light'].colorBgContainer,
      headerBg: graphiteNeutral[dark ? 'dark' : 'light'].colorBgContainer,
      bodyBg: graphiteNeutral[dark ? 'dark' : 'light'].colorBgLayout,
    },
  };
}

/** 暗色链接/主文字补丁：派生链第二参是前一算法的产出（此处必有值——排在 darkAlgorithm 之后）。 */
function darkLinkAlgorithm(palette: string[]): MappingAlgorithm {
  return (_seedToken, mapToken) => ({
    ...(mapToken as MapToken),
    colorLink: palette[8],
    colorPrimaryText: palette[8],
  });
}

/** 完整主题配置（ThemeProvider 消费；cssVar 桥接 CSS 变量，§13.5）。 */
export function buildThemeConfig(dark: boolean, preset: UiPreset = deepSeaGraphite): ThemeConfig {
  const seed = dark ? buildDarkTokens(preset) : buildLightTokens(preset);
  const darkPalette = dark ? deriveDarkPalette(preset) : [];
  const algorithm: ThemeConfig['algorithm'] = dark
    ? [theme.darkAlgorithm, darkLinkAlgorithm(darkPalette)]
    : [theme.defaultAlgorithm];
  const derived = theme.getDesignToken({
    token: seed,
    algorithm,
  }) as unknown as Record<string, string>;
  return {
    token: seed,
    algorithm,
    components: buildComponents(dark, derived),
    cssVar: {key: 'uwork-console'}, // cssVar 桥接（§13.5；v6 形态为对象）
  };
}

/** 数据可视化色板（§3.8；色相+明度+图案+标签共同区分，不含紫）。 */
export const chartPalette = [
  '#1F4FA6',
  '#2563EB',
  '#047857',
  '#B45309',
  '#DB2777',
  '#06B6D4',
  '#65A30D',
  '#475569',
] as const;
