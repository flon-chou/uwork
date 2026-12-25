import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "../../theme";

const tokensCss = readFileSync(
  path.resolve(process.cwd(), "src/renderer/src/theme/tokens.css"),
  "utf-8",
);

function brightnessBlock(brightness: "light" | "dark"): string {
  const match = new RegExp(`\\[data-uw-brightness="${brightness}"\\]\\s*\\{([\\s\\S]*?)\\}`)
    .exec(tokensCss);
  if (match === null) throw new Error(`明度块不存在：${brightness}`);
  return match[1];
}

function token(block: string, name: string): string {
  const match = new RegExp(`${name}\\s*:\\s*(#[0-9a-f]{6});`, "i").exec(block);
  if (match === null) throw new Error(`实色 token 不存在：${name}`);
  return match[1];
}

// 状态文字对比度矩阵（2026-12 瓷白/冷石墨表面板）：四类状态文字对三张常用表面 ≥4.5。
const matrix = {
  light: {
    text: { success: "#137540", warning: "#8f5d00", error: "#b3261e", info: "#1b5f7d", gold: "#7a5600" },
    surfaces: ["#F0F3F6", "#F8F9FA", "#FFFFFF"],
  },
  dark: {
    text: { success: "#4ade80", warning: "#fbbf24", error: "#fca5a5", info: "#60c5fa", gold: "#e5b21e" },
    surfaces: ["#1A1D21", "#22262B", "#2B3036"],
  },
};

describe("状态文字对比度矩阵", () => {
  for (const [axis, value] of Object.entries(matrix)) {
    for (const [role, color] of Object.entries(value.text)) {
      for (const surface of value.surfaces) {
        it(`${axis} ${role} 对 ${surface} ≥4.5`, () => {
          expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});

// 中性文字对比度回归矩阵：亮暗两轴的三级/四级文字对全部中性表面 ≥4.5
// （侧栏分组名、设置导航分组名、认证副标题与空态提示均落在此族）。
describe("中性文字对比度矩阵", () => {
  const roles = {
    secondary: "--uw-text-secondary",
    tertiary: "--uw-text-tertiary",
    quaternary: "--uw-text-quaternary",
  };
  const surfaces = {
    light: ["sidebar", "sunken", "canvas", "container", "elevated"],
    dark: ["sunken", "layout", "sidebar", "canvas", "container", "elevated"],
  } as const;
  for (const axis of ["light", "dark"] as const) {
    const block = brightnessBlock(axis);
    for (const [role, cssName] of Object.entries(roles)) {
      for (const surface of surfaces[axis]) {
        it(`${axis} ${role} 对 ${surface} ≥4.5`, () => {
          expect(
            contrastRatio(token(block, cssName), token(block, `--uw-bg-${surface}`)),
          ).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
