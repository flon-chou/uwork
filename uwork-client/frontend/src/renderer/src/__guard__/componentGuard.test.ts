import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (["__tests__", "__guard__", "test", "preview"].includes(name)) return [];
    if (statSync(file).isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(name) ? [file] : [];
  });
}

function violations(pattern: RegExp): string[] {
  return sourceFiles(root).flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return pattern.test(text) ? [path.relative(root, file)] : [];
  });
}

describe("组件用法零回退", () => {
  it("Alert 不使用 message", () => {
    expect(violations(/<Alert\b[^>]*\bmessage\s*=/s)).toEqual([]);
  });

  it("Space 不使用 direction", () => {
    expect(violations(/<Space\b[^>]*\bdirection\s*=/s)).toEqual([]);
  });

  it("列表统一经 DataList", () => {
    expect(violations(/<List\b/)).toEqual([]);
  });

  it("危险动作统一经 DangerButton", () => {
    const files = sourceFiles(root).filter((file) => !file.endsWith("components/ui/DangerButton.tsx"));
    expect(files.filter((file) => /<Button\b[^>]*\sdanger\b/s.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("模型偏好不使用原生下拉与滑杆", () => {
    const files = sourceFiles(path.join(root, "components/models"));
    expect(files.filter((file) => /<select\b|type=["']range["']/.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("日期与时间选择统一经 AntD Picker，不使用原生日期时间输入", () => {
    const files = sourceFiles(root);
    expect(files.filter((file) => /<input\b[^>]*\btype=["'](?:date|time|datetime-local|month|week)["']/s.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});
