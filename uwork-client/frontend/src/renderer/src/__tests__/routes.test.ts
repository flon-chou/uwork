import { describe, expect, it } from "vitest";
import { navigationItems, routeItems } from "../routes";

describe("导航清单", () => {
  it("上部为空，底部三项无分组；计费不在主导航（入口收敛到设置中心）", () => {
    expect(navigationItems("top")).toEqual([]);
    expect(navigationItems("bottom").map((item) => item.label)).toEqual([
      "专家", "扩展能力", "知识库",
    ]);
    expect(routeItems.some((item) => item.path === "/settings/billing")).toBe(true);
    expect(routeItems.find((item) => item.path === "/settings/billing")?.placement).toBeUndefined();
    expect(routeItems.some((item) => item.path === "/billing")).toBe(false);
  });

  it("设置中心三段分组与旧工作空间页退役", () => {
    expect(routeItems.some((item) => item.path === "/workspace")).toBe(false);
    for (const path of [
      "/settings", "/settings/appearance", "/settings/billing", "/settings/models", "/settings/capabilities",
      "/settings/hooks", "/settings/experts", "/settings/memory", "/settings/archive", "/settings/data", "/settings/about",
    ]) {
      expect(routeItems.some((item) => item.path === path)).toBe(true);
    }
    expect(routeItems.some((item) => item.path === "/settings/workspaces")).toBe(false);
  });

  it("旧我的能力页退役，新入口不占底部导航", () => {
    expect(routeItems.some((item) => item.path === "/library")).toBe(false);
    expect(routeItems.find((item) => item.path === "/settings/capabilities")?.placement).toBeUndefined();
    expect(navigationItems("bottom").some((item) => item.path === "/settings/capabilities")).toBe(false);
  });

  it("概览不进入导航清单且路径唯一", () => {
    expect(routeItems.some((item) => item.path === "/home")).toBe(false);
    expect(new Set(routeItems.map((item) => item.path)).size).toBe(routeItems.length);
  });
});
