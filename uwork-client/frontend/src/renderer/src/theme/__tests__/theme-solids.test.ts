// 实色单源等值＋对比度断言面（2026-11-23 审核轮修复的看守测试）：
// 1) BASE_SOLIDS 与 tokens.css、皮肤实色覆盖与 skins/<id>.css 逐键相等（防 CSS/JS 漂移）；
// 2) 四组合（明暗×纸墨/黛山）按角色断言对比度：正文/次级 ≥4.5、元信息 ≥3、链接 ≥4.5、
//    实底按钮文字 ≥4.5、选中前景对合成选中底 ≥4.5；
// 3) antd 派生回归：colorLink/colorLinkActive 不再黑派生、colorSplit 不再近不可见、
//    种子面零 var()（修复前 colorLink=#000000/#030303 的直接回归锚点）。
// CSS 原文经 node:fs 读取（vitest 对 .css?raw 有吞并风险，不走导入魔法）。

import { theme as antdTheme } from "antd";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio, solidTextOnPrimary, themeForAppearance } from "../../theme";
import { SKINS, skinById } from "../skins";
import { BASE_SOLIDS, effectiveSolids, type SolidValues } from "../solids";

// vitest 的 import.meta.url 指向变换后虚拟路径，改以进程 cwd（＝frontend 包根）定位
const themeDir = path.resolve(process.cwd(), "src/renderer/src/theme");
const tokensCss = readFileSync(path.join(themeDir, "tokens.css"), "utf-8");
const daiCss = readFileSync(path.join(themeDir, "skins", "dai.css"), "utf-8");

const KEY_TO_CSS: Record<keyof SolidValues, string> = {
  textPrimary: "--uw-text-primary",
  textSecondary: "--uw-text-secondary",
  textTertiary: "--uw-text-tertiary",
  bgContainer: "--uw-bg-container",
  bgElevated: "--uw-bg-elevated",
  bgCanvas: "--uw-bg-canvas",
  bgMask: "--uw-bg-mask",
  bgTooltip: "--uw-bg-tooltip",
  borderDefault: "--uw-border-default",
  borderSubtle: "--uw-border-subtle",
  actionPrimary: "--uw-action-primary",
  actionPrimaryText: "--uw-action-primary-text",
  actionPrimaryHover: "--uw-action-primary-hover",
  selectedFg: "--uw-selected-fg",
  selectedBg: "--uw-selected-bg",
  onPrimary: "--uw-text-on-primary",
};

function cssBlock(css: string, selector: string): string {
  const match = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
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

/** 半透明底先与基色合成（与 theme.ts composite 同式），供选中底对比。 */
function compositeOver(overlay: string, base: string): string {
  const f = parseColor(overlay);
  const b = parseColor(base);
  const mix = (fc: number, bc: number) => Math.round(f.a * fc + (1 - f.a) * bc);
  return `rgb(${mix(f.r, b.r)}, ${mix(f.g, b.g)}, ${mix(f.b, b.b)})`;
}

describe("实色单源等值（CSS↔JS 防漂移）", () => {
  it("BASE_SOLIDS 与 tokens.css 两明度块逐键相等", () => {
    for (const brightness of ["light", "dark"] as const) {
      const block = cssBlock(tokensCss, `[data-uw-brightness="${brightness}"]`);
      for (const [key, cssName] of Object.entries(KEY_TO_CSS) as Array<[keyof SolidValues, string]>) {
        expect(cssVar(block, cssName), `${brightness}/${cssName}`).toBe(BASE_SOLIDS[brightness][key]);
      }
    }
  });

  it("黛山皮肤实色覆盖与 skins/dai.css 逐键相等（未覆盖键不虚报）", () => {
    const dai = skinById("dai").solids;
    expect(dai).toBeDefined();
    for (const brightness of ["light", "dark"] as const) {
      const block = cssBlock(daiCss, `[data-uw-theme="dai"][data-uw-brightness="${brightness}"]`);
      for (const [key, value] of Object.entries(dai![brightness]) as Array<[keyof SolidValues, string]>) {
        expect(cssVar(block, KEY_TO_CSS[key]), `dai ${brightness}/${KEY_TO_CSS[key]}`).toBe(value);
      }
    }
  });
});

describe("对比度断言面（四组合×角色分列；WCAG AA）", () => {
  for (const skin of SKINS) {
    for (const brightness of ["light", "dark"] as const) {
      it(`${skin.name}（${brightness}）：文字/链接/按钮/选中各角色达标`, () => {
        const s = effectiveSolids(brightness, skin.solids?.[brightness]);
        // 正文与次级文本：对容器与画布 ≥4.5
        for (const bg of [s.bgContainer, s.bgCanvas]) {
          expect(contrastRatio(s.textPrimary, bg), `正文/${bg}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(s.textSecondary, bg), `次级/${bg}`).toBeGreaterThanOrEqual(4.5);
        }
        // 元信息（三级）：≥3.0（client-ui §7 图形与元信息口径；非正文）
        expect(contrastRatio(s.textTertiary, s.bgContainer), "元信息/容器").toBeGreaterThanOrEqual(3.0);
        // 链接文字：对容器 ≥4.5
        expect(contrastRatio(s.actionPrimaryText, s.bgContainer), "链接/容器").toBeGreaterThanOrEqual(4.5);
        // 实底按钮文字（择优纸白/墨黑）：对主色种子 ≥4.5
        const primary = skin.seedPrimary[brightness];
        const solidText = solidTextOnPrimary(primary);
        expect(contrastRatio(solidText, primary), "实底文字/主色").toBeGreaterThanOrEqual(4.5);
        // 选中前景：对合成选中底（选中底对容器合成）≥4.5
        const selectedGround = compositeOver(s.selectedBg, s.bgContainer);
        expect(contrastRatio(s.selectedFg, selectedGround), "选中前景/选中底").toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

describe("antd 派生回归（var() 种子黑派生缺陷的修复锚点）", () => {
  for (const skin of SKINS) {
    for (const brightness of ["light", "dark"] as const) {
      it(`${skin.name}（${brightness}）：colorLink/colorSplit 派生健康、种子面零 var()`, () => {
        const solids = effectiveSolids(brightness, skin.solids?.[brightness]);
        const config = themeForAppearance(brightness, skin.id);
        const t = antdTheme.getDesignToken(config as Parameters<typeof antdTheme.getDesignToken>[0]);
        // 修复前：浅色 #000000／深色 #030303（黑派生）；dark 档 antd 会再加工
        // colorLink（对种子微调），故此处断言可解析＋对比度，不断言透传相等
        expect(t.colorLink).toMatch(/^#[0-9a-f]{6}$/i);
        expect(contrastRatio(String(t.colorLink), solids.bgContainer), "colorLink/容器").toBeGreaterThanOrEqual(4.5);
        expect(t.colorLinkActive).toMatch(/^(#[0-9a-f]{6}|rgba?\()/i);
        expect(contrastRatio(String(t.colorLinkActive), solids.bgCanvas), "colorLinkActive/画布").toBeGreaterThanOrEqual(3.0);
        // 修复前：rgba(0,0,0,0.01)（近不可见分隔线）
        const split = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/.exec(String(t.colorSplit));
        expect(split, "colorSplit 可解析").not.toBeNull();
        if (split !== null) {
          const [, r, g, b, a] = split;
          const nearBlack = Number(r) < 12 && Number(g) < 12 && Number(b) < 12;
          expect(!(nearBlack && Number(a ?? 1) < 0.06), "colorSplit 非近不可见黑").toBe(true);
        }
        // 种子面零 var()：表面/描边种子实色且等于单源（bg/layout/border 为透传面）
        expect(t.colorBgContainer).toBe(solids.bgContainer);
        expect(t.colorBgElevated).toBe(solids.bgElevated);
        expect(t.colorBgLayout).toBe(solids.bgCanvas);
        expect(t.colorBorder).toBe(solids.borderDefault);
        expect(t.colorBorderSecondary).toBe(solids.borderSubtle);
        // 实底文字（经 colorTextLightSolid 下发）达标
        expect(contrastRatio(String(t.colorTextLightSolid), String(t.colorPrimary)), "实底文字/主色").toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
