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
const shellCss = readFileSync(path.resolve(root, "components/shell.css"), "utf8");

describe("样式阶梯", () => {
  it("字号使用 rem/token，圆角只取 6/10/14/16/999", () => {
    for (const file of allCss) {
      const css = readFileSync(file, "utf8");
      expect(css, `${file} 字号`).not.toMatch(/font-size:\s*\d+px/);
    }
    for (const file of files) {
      const css = readFileSync(file, "utf8");
      const radii = [...css.matchAll(/border-radius:\s*(\d+)px/g)].map((match) => Number(match[1]));
      expect(radii.every((radius) => [6, 10, 14, 16, 999].includes(radius)), `${file} 圆角`).toBe(true);
    }
  });

  it("客户端字重不使用 650", () => {
    for (const file of allCss) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/font-weight:\s*650\b/);
    }
  });

  it("侧栏切换钮为无边框、无投影、恒无底色的 no-drag 纯图标按钮，hover 仅变色", () => {
    expect(shellCss).toMatch(/\.uw-sidebar-toggle\s*\{[^}]*-webkit-app-region:\s*no-drag/s);
    expect(shellCss).not.toMatch(/\.uw-sidebar-toggle\s*\{[^}]*border:\s*1px/s);
    expect(shellCss).not.toMatch(/\.uw-sidebar-toggle\s*\{[^}]*box-shadow:/s);
    expect(shellCss).not.toMatch(/\.uw-sidebar-toggle[^{]*\{[^}]*background:\s*var\(/s);
    expect(shellCss).toMatch(/\.uw-sidebar-toggle:hover\s*\{[^}]*color:\s*var\(--uw-action-primary-text\)/s);
  });

  it("组件层无 !important", () => {
    for (const file of allCss) {
      expect(readFileSync(file, "utf8"), file).not.toContain("!important");
    }
  });
});
