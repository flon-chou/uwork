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

describe("色值字面量与壁纸范围棘轮", () => {
  it("tokens.css 之外只减不增，旧外观生效键不回流", () => {
    let literals = 0;
    for (const file of files(root)) {
      const source = readFileSync(file, "utf8");
      if (file.endsWith(path.join("theme", "tokens.css"))) continue;
      literals += (source.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []).length;
      expect(source, file).not.toContain("appearance.theme");
    }
    expect(literals).toBeLessThanOrEqual(BASELINE_LITERALS);
  });

  it("--uw-theme-wallpaper 只允许出现在空态与外观页大预览（§7 范围红线）", () => {
    // 写入点：main.tsx（根门面）＋ theme/rootSync.ts（根属性同步收口）；
    // 消费点：chat.css（.uw-chat-empty-page 整页空态）＋ shell.css（大预览）
    const allowed = new Set([
      "main.tsx",
      path.join("theme", "rootSync.ts"),
      path.join("pages", "chat.css"),
      path.join("components", "shell.css"),
    ]);
    for (const file of files(root)) {
      const source = readFileSync(file, "utf8");
      if (allowed.has(path.relative(root, file))) continue;
      expect(source, path.relative(root, file)).not.toContain("--uw-theme-wallpaper");
    }
  });

  it("壁纸消费点只随根壁纸标记门控，禁止 backdrop-filter 与远程壁纸", () => {
    const chatCss = readFileSync(path.join(root, "pages", "chat.css"), "utf8");
    const shellCss = readFileSync(path.join(root, "components", "shell.css"), "utf8");
    expect(chatCss).toMatch(/\[data-uw-wallpaper="on"\] \.uw-chat-empty-page\s*\{[^}]*--uw-theme-wallpaper/s);
    expect(shellCss).toMatch(/\[data-uw-wallpaper="on"\] \.uw-appearance-hero-main\s*\{[^}]*--uw-theme-wallpaper/s);
    // 全仓（渲染层源码）零 backdrop-filter、零远程壁纸
    for (const file of files(root)) {
      const source = readFileSync(file, "utf8");
      expect(source, path.relative(root, file)).not.toMatch(/backdrop-filter/);
      expect(source, path.relative(root, file)).not.toMatch(/url\(\s*["']?https?:/);
    }
  });
});
