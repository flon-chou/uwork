import { describe, expect, it } from "vitest";
import { navigationItems, routeItems } from "../routes";

describe("导航清单", () => {
  it("上部为空，底部三项无分组；计费不在导航（入口收敛到用量浮窗）", () => {
    expect(navigationItems("top")).toEqual([]);
    expect(navigationItems("bottom").map((item) => item.label)).toEqual([
      "专家", "能力市场", "知识库",
    ]);
    expect(routeItems.some((item) => item.path === "/billing")).toBe(true);
    expect(routeItems.find((item) => item.path === "/billing")?.placement).toBeUndefined();
  });

  it("工作空间独立页退役，设置中心与四个子路由已登记", () => {
    expect(routeItems.some((item) => item.path === "/workspace")).toBe(false);
    for (const path of ["/settings", "/settings/appearance", "/settings/models", "/settings/memory", "/settings/workspaces", "/settings/data", "/settings/about"]) {
      expect(routeItems.some((item) => item.path === path)).toBe(true);
    }
  });

  it("我的能力已登记但不占底部导航", () => {
    expect(routeItems.some((item) => item.path === "/library")).toBe(true);
    expect(routeItems.find((item) => item.path === "/library")?.placement).toBeUndefined();
    expect(navigationItems("bottom").some((item) => item.path === "/library")).toBe(false);
  });

  it("概览不进入导航清单且路径唯一", () => {
    expect(routeItems.some((item) => item.path === "/home")).toBe(false);
    expect(new Set(routeItems.map((item) => item.path)).size).toBe(routeItems.length);
  });
});
