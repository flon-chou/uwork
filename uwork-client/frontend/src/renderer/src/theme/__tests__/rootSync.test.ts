// US-CLI-70：根属性同步单元守护——data-uw-brightness/data-uw-theme/color-scheme 恒同步，
// 壁纸态携带 --uw-theme-wallpaper＋data-uw-wallpaper 标记，切回默认一并移除。

import { describe, expect, it } from "vitest";
import { applyRootAppearance } from "../rootSync";
import { resolveAppearance } from "../../theme";

function root(): HTMLElement {
  return document.documentElement;
}

function reset(): void {
  const node = root();
  node.removeAttribute("data-uw-brightness");
  node.removeAttribute("data-uw-theme");
  node.removeAttribute("data-uw-wallpaper");
  node.style.removeProperty("--uw-theme-wallpaper");
  node.style.removeProperty("color-scheme");
}

describe("根属性同步（applyRootAppearance）", () => {
  it("默认明度三常量同步，无壁纸标记与壁纸变量", () => {
    reset();
    applyRootAppearance(resolveAppearance("system", false));
    expect(root().dataset.uwBrightness).toBe("light");
    expect(root().dataset.uwTheme).toBe("light");
    expect(root().style.colorScheme).toBe("light");
    expect(root().dataset.uwWallpaper).toBeUndefined();
    expect(root().style.getPropertyValue("--uw-theme-wallpaper")).toBe("");
  });

  it("壁纸主题：明度/主题同步＋壁纸变量与标记齐备", () => {
    reset();
    applyRootAppearance(resolveAppearance("sea-sunset", true));
    expect(root().dataset.uwBrightness).toBe("light");
    expect(root().dataset.uwTheme).toBe("sea-sunset");
    expect(root().dataset.uwWallpaper).toBe("on");
    expect(root().style.getPropertyValue("--uw-theme-wallpaper")).toContain("url(");
  });

  it("切回默认主题：壁纸变量与标记移除（零壁纸痕迹）", () => {
    reset();
    applyRootAppearance(resolveAppearance("night-galaxy", false));
    expect(root().dataset.uwWallpaper).toBe("on");
    applyRootAppearance(resolveAppearance("dark", false));
    expect(root().dataset.uwBrightness).toBe("dark");
    expect(root().dataset.uwTheme).toBe("dark");
    expect(root().dataset.uwWallpaper).toBeUndefined();
    expect(root().style.getPropertyValue("--uw-theme-wallpaper")).toBe("");
  });
});
