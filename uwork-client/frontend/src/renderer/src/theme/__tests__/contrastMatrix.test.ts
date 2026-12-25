import { describe, expect, it } from "vitest";
import { contrastRatio } from "../../theme";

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
