import { readFileSync } from "node:fs";
import path from "node:path";
import { theme as antdTheme } from "antd";
import { describe, expect, it } from "vitest";
import { resolveAppearanceMode, themeForAppearance } from "../../theme";

const frontend = path.resolve(process.cwd());

describe("明度单轴首帧与算法", () => {
  it("主进程、渲染层与预览桩只携带明度种子", () => {
    const files = [
      "src/main/index.ts", "src/renderer/index.html", "preview/index.html", "preview/main.tsx",
    ];
    for (const file of files) {
      const source = readFileSync(path.join(frontend, file), "utf8");
      expect(source, file).not.toContain("uwTheme");
      expect(source, file).not.toContain("data-uw-theme");
      expect(source, file).not.toContain("getTheme");
      expect(source, file).not.toContain("setTheme");
    }
  });

  it("system 解析与 antd 明暗算法一致", () => {
    expect(resolveAppearanceMode("system", true)).toBe("dark");
    expect(resolveAppearanceMode("system", false)).toBe("light");
    const light = antdTheme.getDesignToken(themeForAppearance("light") as Parameters<typeof antdTheme.getDesignToken>[0]);
    const dark = antdTheme.getDesignToken(themeForAppearance("dark") as Parameters<typeof antdTheme.getDesignToken>[0]);
    expect(light.colorBgLayout).not.toBe(dark.colorBgLayout);
  });
});
