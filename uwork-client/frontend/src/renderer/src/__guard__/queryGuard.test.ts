import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const baseline = 0;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (name === "__tests__" || name === "__guard__" || name === "queries") return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(name) ? [file] : [];
  });
}

describe("查询层棘轮", () => {
  it("生产源码直取账号级 useQuery 只许下降", () => {
    const hits = sourceFiles(root).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/useQuery\s*[<(]/g)].map(() => file);
    });
    expect(hits.length).toBeLessThanOrEqual(baseline);
  });
});
