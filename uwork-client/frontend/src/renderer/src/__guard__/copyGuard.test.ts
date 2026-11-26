import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const forbidden = [/SPEC-\d+/i, /US-CLI-\d+/i, /REQ-[A-Z]+-\d+/i, /MVP/i, /阶段\s*\d+/i, /整体回滚/, /轮询/, /已派生/, /重走管线/, /验签/, /预检/, /网关/];
const baseline = 0;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (["__tests__", "__guard__", "copy", "test", "preview"].includes(name)) return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(name) ? [file] : [];
  });
}

describe("界面文案棘轮", () => {
  it("禁用表达只许下降", () => {
    const hits = sourceFiles(root).flatMap((file) => {
      const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      const lines = source.split("\n");
      return lines.flatMap((line, index) => forbidden.filter((pattern) => pattern.test(line)).map(() => `${file}:${index + 1}`));
    });
    expect(hits.length).toBeLessThanOrEqual(baseline);
  });

  it("接口 detail 不作为主文案直接渲染", () => {
    const direct = sourceFiles(root).filter((file) => {
      if (file.endsWith("api.ts") || file.includes(`${path.sep}copy${path.sep}`)) return false;
      return /\bbody\.detail\b|\bresult\?\.detail\b/.test(readFileSync(file, "utf8"));
    });
    expect(direct).toEqual([]);
  });
});
