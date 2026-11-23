import { describe, expect, it } from "vitest";
import { navigationItems, routeItems } from "../routes";

describe("导航清单", () => {
  it("上部只有工作空间，底部四项无分组", () => {
    expect(navigationItems("top").map((item) => item.label)).toEqual(["工作空间"]);
    expect(navigationItems("bottom").map((item) => item.label)).toEqual([
      "专家", "能力市场", "知识库", "计费与套餐",
    ]);
  });

  it("概览不进入导航清单且路径唯一", () => {
    expect(routeItems.some((item) => item.path === "/home")).toBe(false);
    expect(new Set(routeItems.map((item) => item.path)).size).toBe(routeItems.length);
  });
});
