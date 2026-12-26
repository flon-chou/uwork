import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../App";
import { NotFound } from "../NotFound";
import { routeItems } from "../../routes";
import { authStore } from "../../authStore";

const root = path.resolve(process.cwd(), "src/renderer/src");

afterEach(() => {
  vi.unstubAllGlobals();
  authStore.set(null);
  authStore.setRestoreStatus("idle");
});

describe("路由清单", () => {
  it("App 不在 routes.ts 之外声明路径，清单无 /home", () => {
    const app = readFileSync(path.join(root, "App.tsx"), "utf8");
    expect(app).not.toMatch(/<Route\s+path=/);
    expect(routeItems.some((item) => item.path === "/home")).toBe(false);
    expect(routeItems.some((item) => item.path === "/workspace")).toBe(false);
    for (const path of ["/settings/appearance", "/settings/models", "/settings/capabilities", "/settings/experts", "/settings/personal-preference", "/settings/memory", "/settings/archive", "/settings/data", "/settings/about"]) {
      expect(routeItems.some((item) => item.path === path)).toBe(true);
    }
    expect(new Set(routeItems.map((item) => item.path)).size).toBe(routeItems.length);
  });

  it("未知路由渲染 404，不回首页循环", async () => {
    vi.stubGlobal("uwork", {
      auth: { restore: () => Promise.resolve({ account: null, restore_status: "logged_out" }) },
      invite: { onToken: () => () => {} },
      settings: { getAppearance: () => Promise.resolve({ mode: "system" }) },
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/not-found"]}><App /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByText("页面不存在")).toBeInTheDocument();
  });

  it("404 页提供返回新会话入口", () => {
    render(<MemoryRouter><NotFound /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "返回新会话" })).toHaveAttribute("href", "/");
  });
});
