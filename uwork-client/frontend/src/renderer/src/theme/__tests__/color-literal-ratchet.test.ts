import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(process.cwd(), "src/renderer/src");
const BASELINE_LITERALS = 55;

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : files(full);
    return /\.(ts|tsx|css)$/.test(entry.name) ? [full] : [];
  });
}

describe("色值字面量棘轮", () => {
  it("tokens.css 之外只减不增，且不存在第二主题轴", () => {
    let literals = 0;
    for (const file of files(root)) {
      const source = readFileSync(file, "utf8");
      if (file.endsWith(path.join("theme", "tokens.css"))) continue;
      literals += (source.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).length;
      expect(source, file).not.toContain("data-uw-theme");
      expect(source, file).not.toContain("appearance.theme");
    }
    expect(literals).toBeLessThanOrEqual(BASELINE_LITERALS);
  });
});
