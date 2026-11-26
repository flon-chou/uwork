import { describe, expect, it } from "vitest";
import { contrastRatio } from "../../theme";

const matrix = {
  light: {
    text: { success: "#137540", warning: "#8f5d00", error: "#b3261e", info: "#1b5f7d", gold: "#7a5600" },
    surfaces: ["#f3f0e9", "#f8f6ef", "#fffefa"],
  },
  dark: {
    text: { success: "#4ade80", warning: "#fbbf24", error: "#fca5a5", info: "#60c5fa", gold: "#e5b21e" },
    surfaces: ["#232921", "#2b332a", "#343d32"],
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
