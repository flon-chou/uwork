import { readFileSync } from "node:fs";
import path from "node:path";
import { theme as antdTheme } from "antd";
import { describe, expect, it } from "vitest";
import { resolveAppearance, themeForAppearance } from "../../theme";

const frontend = path.resolve(process.cwd());

describe("主题解析与首帧（US-CLI-70）", () => {
  it("主进程、渲染层与预览桩只携带明度种子（首帧不带主题态）", () => {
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

  it("system 解析与 antd 明暗算法一致；默认两轴取色不同", () => {
    expect(resolveAppearance("system", true).brightness).toBe("dark");
    expect(resolveAppearance("system", false).brightness).toBe("light");
    const light = antdTheme.getDesignToken(
      themeForAppearance(resolveAppearance("light", false)) as Parameters<typeof antdTheme.getDesignToken>[0],
    );
    const dark = antdTheme.getDesignToken(
      themeForAppearance(resolveAppearance("dark", false)) as Parameters<typeof antdTheme.getDesignToken>[0],
    );
    expect(light.colorBgLayout).not.toBe(dark.colorBgLayout);
  });
});
