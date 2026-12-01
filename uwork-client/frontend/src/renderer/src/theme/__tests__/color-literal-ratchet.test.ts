import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(process.cwd(), "src/renderer/src");
// 基线（2026-12 主题库）：tokens.css 之外的字面量只减不增；主题注册表/壁纸遮罩
// 落地后，registry.ts 六主题 accent＋solids.ts 六主题实色按登记计数。
const BASELINE_LITERALS = 120;

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : files(full);
    return /\.(ts|tsx|css)$/.test(entry.name) ? [full] : [];
  });
}

describe("色值字面量棘轮", () => {
  it("tokens.css 之外只减不增，且旧外观生效键不回流", () => {
    let literals = 0;
    for (const file of files(root)) {
      const source = readFileSync(file, "utf8");
      if (file.endsWith(path.join("theme", "tokens.css"))) continue;
      literals += (source.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).length;
      expect(source, file).not.toContain("appearance.theme");
      // data-uw-theme 根属性同步唯一合法写入点＝main.tsx（dataset.uwTheme）
      if (!file.endsWith("main.tsx")) {
        expect(source, file).not.toContain("uwTheme");
        expect(source, file).not.toContain("data-uw-theme");
      }
    }
    expect(literals).toBeLessThanOrEqual(BASELINE_LITERALS);
  });
});
