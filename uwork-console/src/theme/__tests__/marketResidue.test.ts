// G3 清理断言：MarketEmpty 死组件已物理删除、market.css 无 .mk-empty 残留、源码无引用。
// （覆盖审计 2026-12 G3：死组件/残留样式/陈旧注释均为非用户可见清理项。）

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {describe, expect, it} from "vitest";

const src = path.resolve(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (name === "__tests__") return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.(tsx?|css)$/.test(name) ? [file] : [];
  });
}

describe("G3 残留清理", () => {
  it("MarketEmpty 死组件已物理删除", () => {
    expect(existsSync(path.join(src, "components/market/MarketEmpty.tsx"))).toBe(false);
  });

  it("market.css 无 .mk-empty 残留", () => {
    const css = readFileSync(path.join(src, "theme/market.css"), "utf8");
    expect(css).not.toMatch(/\.mk-empty/);
  });

  it("源码不再引用 MarketEmpty / mk-empty 类", () => {
    const offenders = sourceFiles(src).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /\bMarketEmpty\b|["'\s]mk-empty/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});