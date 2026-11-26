import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(file);
    return entry.name.endsWith(".css") ? [file] : [];
  });
}

const allCss = cssFiles(root);
const files = allCss.filter((file) => !file.endsWith("theme/tokens.css") && !file.endsWith("components/auth.css"));

describe("样式阶梯", () => {
  it("字号只取 12/13/14/16/20/28，圆角只取 6/10/14/16/999", () => {
    for (const file of files) {
      const css = readFileSync(file, "utf8");
      const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((match) => Number(match[1]));
      const radii = [...css.matchAll(/border-radius:\s*(\d+)px/g)].map((match) => Number(match[1]));
      expect(sizes.every((size) => [12, 13, 14, 16, 20, 28].includes(size)), `${file} 字号`).toBe(true);
      expect(radii.every((radius) => [6, 10, 14, 16, 999].includes(radius)), `${file} 圆角`).toBe(true);
    }
  });

  it("组件层无 !important", () => {
    for (const file of allCss) {
      expect(readFileSync(file, "utf8"), file).not.toContain("!important");
    }
  });
});
