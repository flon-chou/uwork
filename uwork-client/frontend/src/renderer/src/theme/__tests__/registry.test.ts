// US-CLI-70 主题库：注册表登记完整性、解析语义与壁纸资产（2026-12 终裁口径守护）。

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APPEARANCE_SELECTIONS,
  THEME_BRIGHTNESS,
  isAppearanceSelection,
  resolveAppearanceBrightness,
  type ThemeId,
} from "../../../../shared/appearance";
import { THEMES, defaultThemes, themeById, wallpaperThemes } from "../registry";
import { resolveAppearance } from "../../theme";

describe("主题注册表（US-CLI-70）", () => {
  it("六个主题 ID 唯一且完整，与共享值域去掉 system 后一致", () => {
    const ids = THEMES.map((meta) => meta.id);
    expect(new Set(ids).size).toBe(ids.length);
    const expected = APPEARANCE_SELECTIONS.filter((value) => value !== "system");
    expect([...ids].sort()).toEqual([...expected].sort());
  });

  it("默认主题无壁纸；壁纸主题固定明度且有壁纸", () => {
    for (const meta of THEMES) {
      if (meta.kind === "default") {
        expect(meta.wallpaper, meta.id).toBeNull();
        expect(["light", "dark"]).toContain(meta.brightness);
      } else {
        expect(meta.wallpaper, meta.id).toBeTruthy();
        // 壁纸主题固定明度（三亮一暗），注册表与共享映射一致
        expect(meta.brightness).toBe(THEME_BRIGHTNESS[meta.id]);
      }
    }
    expect(defaultThemes().map((meta) => meta.id)).toEqual(["light", "dark"]);
    expect(wallpaperThemes().map((meta) => meta.id)).toEqual([
      "forest-mist", "sea-sunset", "mountain-breeze", "night-galaxy",
    ]);
  });

  it("四张壁纸资产真实存在且为登记的 PNG", () => {
    const assetsDir = path.resolve(process.cwd(), "src/renderer/src/theme/assets");
    for (const meta of wallpaperThemes()) {
      const file = path.basename(meta.wallpaper ?? "");
      expect(existsSync(path.join(assetsDir, file)), `${meta.id} → ${file}`).toBe(true);
      // PNG 魔数
      const head = readFileSync(path.join(assetsDir, file)).subarray(0, 8);
      expect(head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    }
  });

  it("themeById 未登记 ID 抛错；system 不在注册表", () => {
    expect(() => themeById("neon-glass" as ThemeId)).toThrow();
    expect((THEMES as unknown as { id: string }[]).some((meta) => meta.id === "system")).toBe(false);
  });

  it("system 只解析默认浅深；壁纸主题忽略 OS 明暗", () => {
    expect(resolveAppearance("system", false)).toEqual({
      selection: "system", themeId: "light", brightness: "light", wallpaper: null,
    });
    expect(resolveAppearance("system", true)).toEqual({
      selection: "system", themeId: "dark", brightness: "dark", wallpaper: null,
    });
    for (const id of ["forest-mist", "sea-sunset", "mountain-breeze"] as ThemeId[]) {
      expect(resolveAppearance(id, true).brightness).toBe("light");
      expect(resolveAppearance(id, false).brightness).toBe("light");
      expect(resolveAppearance(id, false).wallpaper).toBeTruthy();
      expect(resolveAppearance(id, false).themeId).toBe(id);
    }
    expect(resolveAppearance("night-galaxy", false).brightness).toBe("dark");
    expect(resolveAppearance("night-galaxy", true).brightness).toBe("dark");
    expect(resolveAppearance("light", true)).toEqual({
      selection: "light", themeId: "light", brightness: "light", wallpaper: null,
    });
    expect(resolveAppearance("dark", false).themeId).toBe("dark");
  });

  it("共享解析函数：system 跟随 OS，其余按固定明度", () => {
    expect(resolveAppearanceBrightness("system", true)).toBe("dark");
    expect(resolveAppearanceBrightness("system", false)).toBe("light");
    expect(resolveAppearanceBrightness("night-galaxy", false)).toBe("dark");
    expect(resolveAppearanceBrightness("forest-mist", true)).toBe("light");
    expect(isAppearanceSelection("forest-mist")).toBe(true);
    expect(isAppearanceSelection("system")).toBe(true);
    expect(isAppearanceSelection("neon-glass")).toBe(false);
    expect(isAppearanceSelection(7)).toBe(false);
  });
});
