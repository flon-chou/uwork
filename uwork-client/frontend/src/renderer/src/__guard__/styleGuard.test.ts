import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const baseline = 0;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (["__tests__", "__guard__", "test", "preview"].includes(name)) return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.tsx$/.test(name) ? [file] : [];
  });
}

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return cssFiles(file);
    return entry.name.endsWith(".css") ? [file] : [];
  });
}

describe("样式治理棘轮", () => {
  it("未标注静态内联样式只许下降", () => {
    const hits = sourceFiles(root).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/style=\{\{/g)].filter((match) => !text.slice(Math.max(0, match.index - 80), match.index).includes("style-dynamic")).length;
    });
    expect(hits.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(baseline);
  });

  it("组件 TSX 与 CSS 不含色值字面量，令牌层除外", () => {
    const tsx = sourceFiles(root).filter((file) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(readFileSync(file, "utf8")));
    const css = cssFiles(root).filter((file) => !file.endsWith("theme/tokens.css"));
    expect([...tsx, ...css.filter((file) => /#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(readFileSync(file, "utf8")))]).toEqual([]);
  });
});

describe("侧栏分组几何契约（T12/C1/C7）", () => {
  const shellCss = () => readFileSync(path.resolve(__dirname, "../components/shell.css"), "utf8");

  it("会话分组标签允许占满可用宽度，标题单行省略", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-conversation-group-head\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.uw-conversation-group-head\s*\{[^}]*width:\s*100%/s);
    expect(css).toMatch(/\.uw-conversation-group-head > button:first-child\s*\{[^}]*min-width:\s*0/s);
    expect(css).toMatch(/\.uw-conversation-group-head > button:first-child span\s*\{[^}]*white-space:\s*nowrap/s);
  });

  it("新建工作空间热区 ≥24（--uw-space-6）", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.uw-conversation-group-add\s*\{[^}]*width:\s*var\(--uw-space-6\)/s);
    expect(css).toMatch(/\.uw-tree \.uw-conversation-group-add\s*\{[^}]*height:\s*var\(--uw-space-6\)/s);
  });
});

describe("settings.css raw px 棘轮（T12A/A3）", () => {
  it("raw px 只减不增（上限 23，优先换 --uw-space-*/--uw-text-*）", () => {
    const css = readFileSync(path.resolve(__dirname, "../pages/settings.css"), "utf8");
    expect((css.match(/\b\d+px\b/g) ?? []).length).toBeLessThanOrEqual(23);
  });
});
