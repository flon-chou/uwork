// UI-1（GUARDRAIL-20）：对比度断言——经 theme.getDesignToken 与官方派生函数取值，不抄色阶常量（避免第二 token 源）。
// 含 Menu 浅/深 override 红验依据：AntD 默认选中文字对比浅 5.73 / 深 2.01，深色不达 AA（console-ui.md §3.7）。

import {generate} from '@ant-design/colors';
import {theme} from 'antd';
import {describe, expect, it} from 'vitest';
import {buildComponents, buildDarkTokens, buildLightTokens, buildThemeConfig, deriveDarkPalette, graphiteNeutral} from '../tokens';
import {deepSeaGraphite} from '../presets';

/** WCAG 2.x 相对亮度对比度。 */
function contrastRatio(foreground: string, background: string): number {
  const luminance = (hex: string): number => {
    const value = hex.replace('#', '').toLowerCase();
    const channels = [0, 2, 4].map(start => {
      const raw = parseInt(value.slice(start, start + 2), 16) / 255;
      return raw <= 0.03928 ? raw / 12.92 : Math.pow((raw + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  };
  const l1 = luminance(foreground);
  const l2 = luminance(background);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const lightDerived = theme.getDesignToken({
  token: buildLightTokens(deepSeaGraphite),
  algorithm: [theme.defaultAlgorithm],
}) as unknown as Record<string, string>;

const darkDerived = theme.getDesignToken({
  token: buildDarkTokens(deepSeaGraphite),
  algorithm: [theme.darkAlgorithm],
}) as unknown as Record<string, string>;

describe('UI-1 浅色关键配对（getDesignToken 派生，§3.7 量测表）', () => {
  it('placeholder 使用 Tertiary，浅深均达到 AA（O8）', () => {
    // 种子 token 显式把 colorTextPlaceholder 绑到 colorTextTertiary（§4.1）
    const lightTokens = buildLightTokens(deepSeaGraphite)!;
    const darkTokens = buildDarkTokens(deepSeaGraphite)!;
    expect(lightTokens.colorTextPlaceholder).toBe(graphiteNeutral.light.colorTextTertiary);
    expect(darkTokens.colorTextPlaceholder).toBe(graphiteNeutral.dark.colorTextTertiary);
    expect(contrastRatio(lightDerived.colorTextPlaceholder, lightDerived.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkDerived.colorTextPlaceholder, darkDerived.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  });

  it('白字/主色 7.70；主色文字/白底与布局底 ≥4.5', () => {
    expect(contrastRatio('#FFFFFF', lightDerived.colorPrimary)).toBeCloseTo(7.70, 1);
    expect(contrastRatio(lightDerived.colorPrimaryText, '#FFFFFF')).toBeCloseTo(7.70, 1);
    expect(contrastRatio(lightDerived.colorPrimary, lightDerived.colorBgLayout)).toBeCloseTo(7.17, 1);
  });

  it('正文/次要/描述配白底与布局底 ≥4.5（17.75/7.69/4.97）', () => {
    expect(contrastRatio(lightDerived.colorText, '#FFFFFF')).toBeCloseTo(17.75, 0);
    expect(contrastRatio(lightDerived.colorTextSecondary, '#FFFFFF')).toBeCloseTo(7.69, 1);
    expect(contrastRatio(lightDerived.colorTextTertiary, '#FFFFFF')).toBeCloseTo(4.97, 1);
    expect(contrastRatio(lightDerived.colorText, lightDerived.colorBgLayout)).toBeCloseTo(16.56, 0);
  });

  it('白字/语义色（成功 5.48 / 警告 5.02 / 危险 4.83）均 ≥4.5', () => {
    expect(contrastRatio('#FFFFFF', lightDerived.colorSuccess)).toBeCloseTo(5.48, 1);
    expect(contrastRatio('#FFFFFF', lightDerived.colorWarning)).toBeCloseTo(5.02, 1);
    expect(contrastRatio('#FFFFFF', lightDerived.colorError)).toBeCloseTo(4.83, 1);
  });

  it('Menu 选中：AntD 默认（colorPrimary 配 colorPrimaryBg）5.73，override 后位置感知更强', () => {
    const defaultRatio = contrastRatio(lightDerived.colorPrimary, lightDerived.colorPrimaryBg);
    expect(defaultRatio).toBeGreaterThanOrEqual(4.5);
    expect(defaultRatio).toBeCloseTo(5.73, 1);
  });

  it('Menu 选中 override（colorPrimaryActive 配 colorPrimaryBg）8.46 达 AA；组件注册表即此值', () => {
    const overriddenRatio = contrastRatio(lightDerived.colorPrimaryActive, lightDerived.colorPrimaryBg);
    expect(overriddenRatio).toBeGreaterThanOrEqual(4.5);
    expect(overriddenRatio).toBeCloseTo(8.46, 1);
    const components = buildComponents(false, lightDerived, deepSeaGraphite);
    const menu = components!.Menu! as {itemSelectedColor: string; itemSelectedBg: string};
    expect(menu.itemSelectedColor).toBe(lightDerived.colorPrimaryActive);
    expect(contrastRatio(menu.itemSelectedColor, menu.itemSelectedBg)).toBeGreaterThanOrEqual(4.5);
  });

  it('浅色终态弱化文字 colorTextTertiary 配填充面 ≥4.5；Quaternary 不达 AA（禁用于正文）', () => {
    expect(contrastRatio(lightDerived.colorTextTertiary, graphiteNeutral.light.colorFillTertiary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightDerived.colorTextQuaternary, graphiteNeutral.light.colorFillTertiary)).toBeLessThan(4.5);
  });
});

describe('UI-1 深色关键配对（getDesignToken + 官方暗色板派生，§3.5）', () => {
  it('主色白字 ≥4.5；正文配容器 ≥4.5', () => {
    expect(contrastRatio('#FFFFFF', darkDerived.colorPrimary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkDerived.colorText, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkDerived.colorTextSecondary, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  });

  it('暗色 Menu 默认对（darkAlgorithm 派生 colorPrimaryText 配 colorPrimaryBg）不达 AA——override 之红验依据', () => {
    const darkSeed = {...buildDarkTokens(deepSeaGraphite)!};
    delete darkSeed.colorLink;
    delete darkSeed.colorPrimaryText;
    const defaultDarkDerived = theme.getDesignToken({
      token: darkSeed,
      algorithm: [theme.darkAlgorithm],
    }) as unknown as Record<string, string>;
    const defaultRatio = contrastRatio(defaultDarkDerived.colorPrimaryText, defaultDarkDerived.colorPrimaryBg);
    expect(defaultRatio).toBeLessThan(4.5);
    expect(defaultRatio).toBeLessThan(3.8);
  });

  it('暗色 Menu 选中态（ant-menu-light 变体取 itemSelected*）配选中底色 ≥4.5', () => {
    const palette = deriveDarkPalette(deepSeaGraphite);
    expect(palette[8]).toBe(generate(deepSeaGraphite.primarySeed, {theme: 'dark'})[8]);
    const components = buildComponents(true, darkDerived, deepSeaGraphite);
    // AntD 6 的 Menu 一律走 ant-menu-light 变体：生效的是 itemSelected*，darkItem* 系列不生效
    const menu = components!.Menu! as {itemSelectedColor: string; itemSelectedBg: string};
    expect(menu.itemSelectedColor).toBe(palette[8]);
    expect(menu.itemSelectedBg).toBe(darkDerived.controlItemBgActive);
    expect(contrastRatio(menu.itemSelectedColor, menu.itemSelectedBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(menu.itemSelectedColor, menu.itemSelectedBg)).toBeCloseTo(5.8, 1);
    // 默认对（不覆盖）不达 AA：回归护栏
    expect(contrastRatio(darkDerived.colorPrimary, darkDerived.controlItemBgActive)).toBeLessThan(4.5);
  });

  it('暗描述 colorTextTertiary（#8A92A6）配浮层 5.28 ≥4.5；Quaternary 暗色不达 AA（终态弱化禁用）', () => {
    expect(contrastRatio(graphiteNeutral.dark.colorTextTertiary, graphiteNeutral.dark.colorBgElevated)).toBeCloseTo(5.28, 1);
    expect(contrastRatio(graphiteNeutral.dark.colorTextQuaternary, graphiteNeutral.dark.colorBgElevated)).toBeLessThan(4.5);
  });
});

describe('UI-1 深海蓝主题与深色交互态', () => {
  it('默认预设使用深海蓝种子', () => {
    expect(deepSeaGraphite.primarySeed).toBe('#1F4FA6');
  });

  it('深色普通链接使用暗色板 Text[8] 且达到 AA', () => {
    const palette = deriveDarkPalette(deepSeaGraphite);
    const darkTokens = buildDarkTokens(deepSeaGraphite)!;
    expect(darkTokens.colorLink).toBe(palette[8]);
    expect(contrastRatio(palette[8]!, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  });

  it('深色普通链接经完整主题管线后仍为 Text[8]', () => {
    const palette = deriveDarkPalette(deepSeaGraphite);
    const derived = theme.getDesignToken(buildThemeConfig(true, deepSeaGraphite)) as unknown as Record<string, string>;
    expect(derived.colorLink).toBe(palette[8]);
    expect(contrastRatio(derived.colorLink, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  });

  it('深色 Tabs 与 Segmented 选中文字使用更亮档且达到 AA', () => {
    const palette = deriveDarkPalette(deepSeaGraphite);
    const components = buildComponents(true, darkDerived, deepSeaGraphite);
    const tabs = components!.Tabs as {itemSelectedColor: string};
    const segmented = components!.Segmented as {itemSelectedColor: string};
    expect(tabs.itemSelectedColor).toBe(palette[9]);
    expect(segmented.itemSelectedColor).toBe(palette[9]);
    expect(contrastRatio(palette[9]!, graphiteNeutral.dark.colorBgContainer)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('UI-1 环境阴影 token', () => {
  it('亮暗 token 使用 deep-sea/graphite 多层柔影且不承担唯一边界', () => {
    expect(buildLightTokens(deepSeaGraphite)!.boxShadowTertiary).toBe(
      '0 1px 2px rgba(31,79,166,0.04), 0 2px 6px rgba(16,24,40,0.06)',
    );
    expect(buildDarkTokens(deepSeaGraphite)!.boxShadowTertiary).toBe(
      '0 1px 2px rgba(0,0,0,0.28), 0 4px 12px rgba(31,79,166,0.10)',
    );
  });
});

describe('UI-1 官方派生算法一致性（§3.1：generate 与设计量测表逐位一致）', () => {
  it('主色阶派生（种子 #1F4FA6）与量测表一致（getDesignToken 应用种子）', () => {
    expect(lightDerived.colorPrimaryBg.toLowerCase()).toBe('#d8dfe6');
    expect(lightDerived.colorPrimaryActive.toLowerCase()).toBe('#123580');
    expect(lightDerived.colorPrimary.toLowerCase()).toBe('#1f4fa6');
  });
});
