// US-CLI-70 主题库：THEME_SOLIDS 与 tokens.css 有效值逐键相等（壁纸主题按
// [data-uw-theme] 覆盖块、其余按明度块），六主题角色对比度 ≥4.5，antd 派生健康。

import { theme as antdTheme } from "antd";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ThemeId } from "../../../../shared/appearance";
import { contrastRatio, resolveAppearance, solidTextOnPrimary, themeForAppearance } from "../../theme";
import { THEMES } from "../registry";
import { THEME_SOLIDS, type SolidValues } from "../solids";

const themeDir = path.resolve(process.cwd(), "src/renderer/src/theme");
const tokensCss = readFileSync(path.join(themeDir, "tokens.css"), "utf-8");
const recipesCss = readFileSync(path.join(themeDir, "recipes.css"), "utf-8");
const KEY_TO_CSS: Record<keyof SolidValues, string> = {
  textPrimary: "--uw-text-primary", textSecondary: "--uw-text-secondary",
  textTertiary: "--uw-text-tertiary", bgContainer: "--uw-bg-container",
  bgElevated: "--uw-bg-elevated", bgCanvas: "--uw-bg-canvas", bgMask: "--uw-bg-mask",
  bgTooltip: "--uw-bg-tooltip", borderDefault: "--uw-border-default",
  borderSubtle: "--uw-border-subtle", actionPrimary: "--uw-action-primary",
  actionPrimaryText: "--uw-action-primary-text", actionPrimaryHover: "--uw-action-primary-hover",
  selectedFg: "--uw-selected-fg", selectedBg: "--uw-selected-bg", onPrimary: "--uw-text-on-primary",
};

function cssBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  if (match === null) throw new Error(`选择器块不存在：${selector}`);
  return match[1];
}

function cssVar(block: string, name: string): string {
  const match = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(block);
  return match === null ? "" : match[1].trim();
}

/** 有效 CSS 值＝明度块基底，壁纸主题再叠 [data-uw-theme] 覆盖。 */
function effectiveCssVar(themeId: ThemeId, cssName: string): string {
  const meta = THEMES.find((candidate) => candidate.id === themeId);
  if (meta === undefined) throw new Error(`未登记主题：${themeId}`);
  const base = cssBlock(tokensCss, `[data-uw-brightness="${meta.brightness}"]`);
  if (meta.kind !== "wallpaper") return cssVar(base, cssName);
  const override = cssBlock(tokensCss, `[data-uw-theme="${meta.id}"]`);
  const overridden = cssVar(override, cssName);
  return overridden !== "" ? overridden : cssVar(base, cssName);
}

function parseColor(value: string): { r: number; g: number; b: number; a: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex !== null) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(value);
  if (rgba === null) throw new Error(`不可解析颜色：${value}`);
  return { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]), a: rgba[4] === undefined ? 1 : Number(rgba[4]) };
}

function compositeOver(overlay: string, base: string): string {
  const f = parseColor(overlay);
  const b = parseColor(base);
  const mix = (fc: number, bc: number) => Math.round(f.a * fc + (1 - f.a) * bc);
  return `rgb(${mix(f.r, b.r)}, ${mix(f.g, b.g)}, ${mix(f.b, b.b)})`;
}

describe("主题实色单源（US-CLI-70）", () => {
  for (const meta of THEMES) {
    it(`${meta.id}：THEME_SOLIDS 与 tokens.css 有效值逐键相等`, () => {
      const solids = THEME_SOLIDS[meta.id];
      for (const [key, cssName] of Object.entries(KEY_TO_CSS) as Array<[keyof SolidValues, string]>) {
        expect(effectiveCssVar(meta.id, cssName), `${meta.id}/${cssName}`).toBe(solids[key]);
      }
    });

    it(`${meta.id}：文字/链接/按钮/选中各角色对比度 ≥4.5`, () => {
      const solids = THEME_SOLIDS[meta.id];
      for (const bg of [solids.bgContainer, solids.bgCanvas]) {
        expect(contrastRatio(solids.textPrimary, bg), `${meta.id} 正文`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(solids.textSecondary, bg), `${meta.id} 次级`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(solids.textTertiary, solids.bgContainer), `${meta.id} 三级`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(solids.actionPrimaryText, solids.bgContainer), `${meta.id} 链接`).toBeGreaterThanOrEqual(4.5);
      const sidebarGround = effectiveCssVar(meta.id, "--uw-bg-sidebar");
      expect(
        contrastRatio(solids.actionPrimaryText, sidebarGround),
        `${meta.id} 侧栏链接`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(solidTextOnPrimary(solids.actionPrimary), solids.actionPrimary),
        `${meta.id} 主色钮`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        solidTextOnPrimary(solids.actionPrimary).toUpperCase(),
        `${meta.id} 主色钮文字源一致`,
      ).toBe(solids.onPrimary.toUpperCase());
      expect(
        effectiveCssVar(meta.id, "--uw-selected-solid-fg").toUpperCase(),
        `${meta.id} 选中实底文字源一致`,
      ).toBe(solids.onPrimary.toUpperCase());
      const selectedGround = compositeOver(solids.selectedBg, solids.bgContainer);
      expect(contrastRatio(solids.selectedFg, selectedGround), `${meta.id} 选中`).toBeGreaterThanOrEqual(4.5);
      const tooltipText = effectiveCssVar(meta.id, "--uw-text-on-tooltip");
      const tooltipGround = compositeOver(effectiveCssVar(meta.id, "--uw-bg-tooltip"), solids.bgContainer);
      expect(contrastRatio(tooltipText, tooltipGround), `${meta.id} 提示`).toBeGreaterThanOrEqual(4.5);
    });

    it(`${meta.id}：antd 派生健康且种子面零 var()`, () => {
      const solids = THEME_SOLIDS[meta.id];
      const config = themeForAppearance(resolveAppearance(meta.id, false));
      const token = antdTheme.getDesignToken(config as Parameters<typeof antdTheme.getDesignToken>[0]);
      expect(token.colorLink).toMatch(/^#[0-9a-f]{6}$/i);
      expect(contrastRatio(String(token.colorLink), solids.bgContainer)).toBeGreaterThanOrEqual(4.5);
      expect(token.colorBgContainer).toBe(solids.bgContainer);
      expect(token.colorBgElevated).toBe(solids.bgElevated);
      expect(token.colorBgLayout).toBe(solids.bgCanvas);
      expect(token.colorBorder).toBe(solids.borderDefault);
      expect(token.colorBorderSecondary).toBe(solids.borderSubtle);
      expect(contrastRatio(String(token.colorTextLightSolid), String(token.colorPrimary))).toBeGreaterThanOrEqual(4.5);
    });

    it(`${meta.id}：控件几何、焦点环与下拉选中态对齐规格（client-ui §4/§7）`, () => {
      const config = themeForAppearance(resolveAppearance(meta.id, false));
      expect(config.token.borderRadius).toBe(6);
      expect(config.token.borderRadiusLG).toBe(10);
      expect(config.token.controlOutline).toBe("0 0 0 2px var(--uw-action-ring)");
      expect(config.components.Card?.borderRadiusLG).toBe(10);
      expect(config.components.Select?.optionSelectedBg).toBe("var(--uw-selected-bg)");
      expect(config.components.Select?.optionSelectedColor).toBe("var(--uw-selected-fg)");
      expect(config.components.Tree?.nodeSelectedBg).toBe("var(--uw-selected-bg)");
      expect(config.components.Tree?.nodeSelectedColor).toBe("var(--uw-selected-fg)");
      expect(config.components.Input?.hoverBorderColor).toBe("var(--uw-border-strong)");
      expect(config.components.Button?.fontWeight).toBe(500);
    });
  }

  it("注册表主题色与 THEME_SOLIDS 主色一致", () => {
    for (const meta of THEMES) {
      expect(meta.accent.toUpperCase(), meta.id).toBe(
        THEME_SOLIDS[meta.id].actionPrimary.toUpperCase(),
      );
    }
  });

  it("Tooltip 前景走 --uw-text-on-tooltip（组件默认 colorTextLightSolid 在暗轴会白字白底）", () => {
    expect(recipesCss).toMatch(
      /\.ant-tooltip\s+\.ant-tooltip-container\s*\{[^}]*color:\s*var\(--uw-text-on-tooltip\)/s,
    );
  });

  it("明暗算法分轴：默认浅/深算法不同", () => {
    const light = themeForAppearance(resolveAppearance("light", false));
    const dark = themeForAppearance(resolveAppearance("dark", false));
    expect(dark.algorithm).not.toEqual(light.algorithm);
  });
});
