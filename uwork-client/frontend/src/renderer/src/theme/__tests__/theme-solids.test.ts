import { theme as antdTheme } from "antd";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, solidTextOnPrimary, themeForAppearance } from "../../theme";
import { BASE_SOLIDS, type SolidValues } from "../solids";

const themeDir = path.resolve(process.cwd(), "src/renderer/src/theme");
const tokensCss = readFileSync(path.join(themeDir, "tokens.css"), "utf-8");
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

describe("明度单轴实色单源", () => {
  it("BASE_SOLIDS 与 tokens.css 两明度块逐键相等", () => {
    for (const brightness of ["light", "dark"] as const) {
      const block = cssBlock(tokensCss, `[data-uw-brightness="${brightness}"]`);
      for (const [key, cssName] of Object.entries(KEY_TO_CSS) as Array<[keyof SolidValues, string]>) {
        expect(cssVar(block, cssName), `${brightness}/${cssName}`).toBe(BASE_SOLIDS[brightness][key]);
      }
    }
  });

  for (const brightness of ["light", "dark"] as const) {
    it(`${brightness}：文字/链接/按钮/选中各角色达标`, () => {
      const solids = BASE_SOLIDS[brightness];
      for (const bg of [solids.bgContainer, solids.bgCanvas]) {
        expect(contrastRatio(solids.textPrimary, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(solids.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(solids.textTertiary, solids.bgContainer)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(solids.actionPrimaryText, solids.bgContainer)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(solidTextOnPrimary(solids.actionPrimary), solids.actionPrimary)).toBeGreaterThanOrEqual(4.5);
      const selectedGround = compositeOver(solids.selectedBg, solids.bgContainer);
      expect(contrastRatio(solids.selectedFg, selectedGround)).toBeGreaterThanOrEqual(4.5);
    });

    it(`${brightness}：antd 派生健康且种子面零 var()`, () => {
      const solids = BASE_SOLIDS[brightness];
      const config = themeForAppearance(brightness);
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

    it(`${brightness}：控件几何、焦点环与下拉选中态对齐规格（client-ui §4/§7）`, () => {
      const config = themeForAppearance(brightness);
      expect(config.token.borderRadius).toBe(6);
      expect(config.token.borderRadiusLG).toBe(10);
      expect(config.token.controlOutline).toBe("0 0 0 2px var(--uw-action-ring)");
      expect(config.components.Card?.borderRadiusLG).toBe(10);
      expect(config.components.Select?.optionSelectedBg).toBe("var(--uw-selected-bg)");
      expect(config.components.Select?.optionSelectedColor).toBe("var(--uw-selected-fg)");
      expect(config.components.Input?.hoverBorderColor).toBe("var(--uw-border-strong)");
      expect(config.components.Button?.fontWeight).toBe(500);
    });
  }
});
