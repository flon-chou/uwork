import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(process.cwd(), "src/renderer/src/theme/tokens.css"), "utf-8");

function block(brightness: string): string {
  const match = new RegExp(`\\[data-uw-brightness="${brightness}"\\]\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  if (match === null) throw new Error("明度块不存在");
  return match[1];
}

function token(source: string, name: string): string {
  const match = new RegExp(`${name}\\s*:\\s*(#[0-9a-f]{6});`, "i").exec(source);
  if (match === null) throw new Error(`实色 token 不存在：${name}`);
  return match[1];
}

function lightness(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const channels = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((value) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = channels;
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
  const f = (value: number) => value > 216 / 24389 ? Math.cbrt(value) : (841 / 108) * value + 4 / 29;
  return 116 * f(y) - 16;
}

describe("表面梯", () => {
  for (const brightness of ["light", "dark"] as const) {
    it(`${brightness}：相邻表面 ΔL*≥2，侧栏与画布≥2.5`, () => {
      const source = block(brightness);
      const order = brightness === "light"
        ? ["sidebar", "sunken", "canvas", "container", "elevated"]
        : ["sunken", "layout", "sidebar", "canvas", "container", "elevated"];
      const values = order.map((name) => lightness(token(source, `--uw-bg-${name}`)));
      for (let index = 1; index < values.length; index += 1) {
        expect(Math.abs(values[index] - values[index - 1]), `${order[index - 1]}→${order[index]}`).toBeGreaterThanOrEqual(2);
      }
      const sidebar = lightness(token(source, "--uw-bg-sidebar"));
      const canvas = lightness(token(source, "--uw-bg-canvas"));
      expect(Math.abs(sidebar - canvas)).toBeGreaterThanOrEqual(2.5);
    });
  }
});
