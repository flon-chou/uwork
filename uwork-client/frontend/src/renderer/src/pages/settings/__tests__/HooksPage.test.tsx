// Hooks 设置页（G2）：按事件分组展示已配置 hooks、绑定启停开关与完整状态。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { HooksPage } from "../HooksPage";

const setEnabled = vi.fn();
const hooksBridge = vi.fn();

const demoPlugin = {
  plugin_id: "aaaaaaaaaaaa",
  plugin_name: "demo-plugin",
  display_name: "演示插件",
  plugin_enabled: true,
  binding_enabled: true,
  binding_id: "plugin:aaaaaaaaaaaa:hooks.json",
  events: [
    { event: "PreToolUse", count: 2 },
    { event: "Stop", count: 1 },
  ],
  skipped: [],
};

const badPlugin = {
  plugin_id: "bbbbbbbbbbbb",
  plugin_name: "bad-plugin",
  display_name: "坏插件",
  plugin_enabled: true,
  binding_enabled: false,
  binding_id: "plugin:bbbbbbbbbbbb:hooks.json",
  events: [{ event: "SessionStart", count: 1 }],
  skipped: ["handler:SessionStart:1"],
};

const offPlugin = {
  plugin_id: "cccccccccccc",
  plugin_name: "off-plugin",
  display_name: "停用插件",
  plugin_enabled: false,
  binding_enabled: true,
  binding_id: "plugin:cccccccccccc:hooks.json",
  events: [{ event: "SessionStart", count: 1 }],
  skipped: [],
};

function stubBridge(overrides: {
  hooks?: ReturnType<typeof vi.fn>;
  setEnabled?: ReturnType<typeof vi.fn>;
} = {}): void {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      hooks: overrides.hooks ?? hooksBridge,
      setEnabled: overrides.setEnabled ?? setEnabled,
    },
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AntdApp>
          <HooksPage />
        </AntdApp>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
  setEnabled.mockReset();
  hooksBridge.mockReset();
  hooksBridge.mockResolvedValue({
    status: 200,
    body: { hooks: [demoPlugin, badPlugin, offPlugin], skipped: ["bbbbbbbbbbbb:handler:SessionStart:1"] },
  });
  setEnabled.mockResolvedValue({ status: 200, body: {} });
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("Hooks 设置页（G2）", () => {
  it("按事件分组展示插件 handler 计数、跳过项与 disabled 态", async () => {
    stubBridge();
    renderPage();

    expect(await screen.findByRole("heading", { name: "PreToolUse" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Stop" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "SessionStart" })).toBeInTheDocument();
    expect(screen.getByText("2 个处理器")).toBeInTheDocument();
    const preSection = screen.getByRole("heading", { name: "PreToolUse" }).closest("section") as HTMLElement;
    expect(within(preSection).getByText("演示插件")).toBeInTheDocument();
    const sessionSection = screen.getByRole("heading", { name: "SessionStart" }).closest("section") as HTMLElement;
    expect(within(sessionSection).getByText("坏插件")).toBeInTheDocument();
    expect(within(sessionSection).getByText("停用插件")).toBeInTheDocument();
    expect(within(sessionSection).getByText(/插件已停用，启用插件后生效/)).toBeInTheDocument();

    const offSwitch = within(sessionSection).getByRole("switch", { name: "启用 停用插件 的 hooks" });
    expect(offSwitch).toBeDisabled();
    expect(offSwitch).toBeChecked();

    expect(screen.getByText("部分 hooks 配置未生效")).toBeInTheDocument();
    expect(screen.getByText("bbbbbbbbbbbb:handler:SessionStart:1")).toBeInTheDocument();
  });

  it("绑定开关复用 enable/disable 绑定键并在成功后刷新读面", async () => {
    stubBridge();
    renderPage();
    const preSection = (await screen.findByRole("heading", { name: "PreToolUse" }))
      .closest("section") as HTMLElement;
    const toggle = within(preSection).getByRole("switch", { name: "启用 演示插件 的 hooks" });
    expect(toggle).toBeChecked();
    const callsBefore = hooksBridge.mock.calls.length;
    await userEvent.click(toggle);
    await waitFor(() => expect(setEnabled).toHaveBeenCalledWith(
      "plugin:aaaaaaaaaaaa:hooks.json", false,
    ));
    await waitFor(() => expect(hooksBridge.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it("启停失败保留原态并给可重试行内错误", async () => {
    setEnabled.mockResolvedValueOnce({ status: 500, body: { detail: "写入失败" } });
    stubBridge();
    renderPage();
    const preSection = (await screen.findByRole("heading", { name: "PreToolUse" }))
      .closest("section") as HTMLElement;
    await userEvent.click(within(preSection).getByRole("switch", { name: "启用 演示插件 的 hooks" }));
    expect(await screen.findByText("Hooks 启停失败，请重试。")).toBeInTheDocument();
    expect(within(preSection).getByRole("switch", { name: "启用 演示插件 的 hooks" })).toBeChecked();
    setEnabled.mockResolvedValueOnce({ status: 200, body: {} });
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(setEnabled).toHaveBeenCalledTimes(2));
  });

  it("加载态显示骨架、空态显示安静文案", async () => {
    let release: (value: { status: number; body: Record<string, unknown> }) => void = () => {};
    const pending = new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      release = resolve;
    });
    const hooks = vi.fn(() => pending);
    stubBridge({ hooks });
    renderPage();
    expect(screen.getByRole("status")).toBeInTheDocument();
    await act(async () => { release({ status: 200, body: { hooks: [], skipped: [] } }); });
    expect(await screen.findByText("暂无已配置的 hooks")).toBeInTheDocument();
  });

  it("读取失败显示行内错误并可重试", async () => {
    const hooks = vi.fn()
      .mockResolvedValueOnce({ status: 500, body: { detail: "内核不可达" } })
      .mockResolvedValueOnce({ status: 200, body: { hooks: [], skipped: [] } });
    stubBridge({ hooks });
    renderPage();
    expect(await screen.findByText("读取失败，请稍后重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    expect(await screen.findByText("暂无已配置的 hooks")).toBeInTheDocument();
    expect(hooks).toHaveBeenCalledTimes(2);
  });
});
