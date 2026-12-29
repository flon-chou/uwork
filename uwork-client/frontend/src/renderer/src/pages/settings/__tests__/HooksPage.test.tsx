// Hooks 设置页（统一聚合＋用户级增删改，§3.20.8）：来源标注、表单校验、保存失败保留草稿、四态。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { MemoryRouter } from "react-router";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../../authStore";
import { HOOK_EVENT_ORDER, HooksPage } from "../HooksPage";

const setEnabled = vi.fn();
const hooksBridge = vi.fn();
const hooksUserBridge = vi.fn();
const hooksUserSaveBridge = vi.fn();

const userRow = {
  source: "user",
  plugin_id: "user",
  plugin_name: "user",
  display_name: "用户级",
  plugin_enabled: true,
  binding_enabled: true,
  binding_id: "user",
  events: [{
    event: "PostToolUse",
    count: 1,
    handlers: [{
      command: "echo hi", args: [], matcher: "Write", timeout: 600,
      async: false, enabled: true, shell: true, group: 0, handler: 0,
    }],
  }],
  skipped: [],
};

const pluginRow = {
  source: "plugin",
  plugin_id: "aaaaaaaaaaaa",
  plugin_name: "demo-plugin",
  display_name: "演示插件",
  plugin_enabled: true,
  binding_enabled: true,
  binding_id: "plugin:aaaaaaaaaaaa:hooks.json",
  events: [{
    event: "PreToolUse",
    count: 1,
    handlers: [{
      command: "./hooks/check", args: ["--a"], matcher: null, timeout: 30,
      async: false, enabled: true, shell: false,
    }],
  }],
  skipped: [],
};

const userConfig = {
  hooks: { PostToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo hi" }] }] },
  state: {},
};

function stubBridge(overrides: {
  hooks?: ReturnType<typeof vi.fn>;
  hooksUser?: ReturnType<typeof vi.fn>;
  hooksUserSave?: ReturnType<typeof vi.fn>;
  setEnabled?: ReturnType<typeof vi.fn>;
} = {}): void {
  vi.stubGlobal("uwork", {
    auth: { getLastAccount: vi.fn(async () => ({ email: null })) },
    capabilities: {
      hooks: overrides.hooks ?? hooksBridge,
      hooksUser: overrides.hooksUser ?? hooksUserBridge,
      hooksUserSave: overrides.hooksUserSave ?? hooksUserSaveBridge,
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
  for (const fn of [setEnabled, hooksBridge, hooksUserBridge, hooksUserSaveBridge]) fn.mockReset();
  hooksBridge.mockResolvedValue({
    status: 200, body: { hooks: [userRow, pluginRow], skipped: ["user:event:Notification"] },
  });
  hooksUserBridge.mockResolvedValue({ status: 200, body: userConfig });
  hooksUserSaveBridge.mockResolvedValue({ status: 200, body: userConfig });
  setEnabled.mockResolvedValue({ status: 200, body: {} });
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("Hooks 设置页（统一聚合＋用户级增删改）", () => {
  it("按事件分组展示用户级与插件行来源标注＋handler 摘要", async () => {
    stubBridge();
    renderPage();
    expect(await screen.findByRole("heading", { name: "PostToolUse" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "PreToolUse" })).toBeInTheDocument();
    const postSection = screen.getByRole("heading", { name: "PostToolUse" }).closest("section") as HTMLElement;
    expect(within(postSection).getByText("用户级")).toBeInTheDocument();
    expect(within(postSection).getByText(/echo hi/)).toBeInTheDocument();
    const preSection = screen.getByRole("heading", { name: "PreToolUse" }).closest("section") as HTMLElement;
    expect(within(preSection).getByText("插件 · 演示插件")).toBeInTheDocument();
    expect(screen.getByText("部分 hooks 配置未生效")).toBeInTheDocument();
  });

  it("新增钩子表单命令为空时展示字段级错误且不关闭", async () => {
    stubBridge();
    renderPage();
    await screen.findByRole("heading", { name: "PostToolUse" });
    await userEvent.click(screen.getByRole("button", { name: "新增钩子" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    expect(await within(dialog).findByText("命令不能为空")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(hooksUserSaveBridge).not.toHaveBeenCalled();
  });

  it("用户级启停保存失败保留草稿并给可重试原因", async () => {
    hooksUserSaveBridge.mockResolvedValue({
      status: 422, body: { detail: { code: "USER_HOOKS_CONFIG_INVALID", message: "配置非法" } },
    });
    stubBridge();
    renderPage();
    const postSection = (await screen.findByRole("heading", { name: "PostToolUse" })).closest("section") as HTMLElement;
    const toggle = within(postSection).getByRole("switch", { name: "启用用户级钩子 echo hi" });
    await userEvent.click(toggle);
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalled());
    expect(await screen.findByText(/保存失败/)).toBeInTheDocument();
  });

  it("插件绑定启停失败保留原态并给可重试行内错误", async () => {
    setEnabled.mockResolvedValueOnce({ status: 500, body: { detail: "写入失败" } });
    stubBridge();
    renderPage();
    const preSection = (await screen.findByRole("heading", { name: "PreToolUse" })).closest("section") as HTMLElement;
    const toggle = within(preSection).getByRole("switch", { name: "启用 演示插件 的 hooks" });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(await screen.findByText("Hooks 启停失败，请重试。")).toBeInTheDocument();
    expect(within(preSection).getByRole("switch", { name: "启用 演示插件 的 hooks" })).toBeChecked();
  });

  it("加载态显示骨架、空态显示安静文案", async () => {
    let release: (value: { status: number; body: Record<string, unknown> }) => void = () => {};
    const pending = new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
      release = resolve;
    });
    stubBridge({ hooks: vi.fn(() => pending) });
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
  });

  it("用户配置未加载/失败时禁止用户级写面（防空基线覆盖真实配置）", async () => {
    const hooksUser = vi.fn().mockResolvedValue({ status: 503, body: { detail: "内核不可达" } });
    stubBridge({ hooksUser });
    renderPage();
    const postSection = (await screen.findByRole("heading", { name: "PostToolUse" }))
      .closest("section") as HTMLElement;
    const toggle = within(postSection).getByRole("switch", { name: "启用用户级钩子 echo hi" });
    expect(toggle).toBeDisabled();
    expect(screen.getByRole("button", { name: "新增钩子" })).toBeDisabled();
    await userEvent.click(toggle);
    expect(hooksUserSaveBridge).not.toHaveBeenCalled();
    expect(await screen.findByText(/用户级 hooks 读取失败/)).toBeInTheDocument();
  });

  it("删除需二次确认，确认后才整份保存", async () => {
    stubBridge();
    renderPage();
    const postSection = (await screen.findByRole("heading", { name: "PostToolUse" }))
      .closest("section") as HTMLElement;
    await userEvent.click(within(postSection).getByRole("button", { name: "删除钩子 echo hi" }));
    const dialog = await screen.findByRole("dialog");
    expect(hooksUserSaveBridge).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalled());
  });

  it("新增钩子填写命令后整份保存", async () => {
    stubBridge();
    renderPage();
    await screen.findByRole("heading", { name: "PostToolUse" });
    await userEvent.click(screen.getByRole("button", { name: "新增钩子" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "命令" }), "echo new");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalled());
    const payload = hooksUserSaveBridge.mock.calls[0][0];
    expect(payload.hooks.PreToolUse.at(-1).hooks.at(-1).command).toBe("echo new");
  });

  it("保存失败保留草稿，重试复用同一份配置", async () => {
    hooksUserSaveBridge.mockResolvedValue({
      status: 422, body: { detail: { code: "USER_HOOKS_CONFIG_INVALID", message: "配置非法" } },
    });
    stubBridge();
    renderPage();
    const postSection = (await screen.findByRole("heading", { name: "PostToolUse" }))
      .closest("section") as HTMLElement;
    await userEvent.click(within(postSection).getByRole("switch", { name: "启用用户级钩子 echo hi" }));
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalledTimes(1));
    const firstPayload = hooksUserSaveBridge.mock.calls[0][0];
    expect(firstPayload.state["PostToolUse:0:0"]).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalledTimes(2));
    expect(hooksUserSaveBridge.mock.calls[1][0]).toEqual(firstPayload);
  });

  it("编辑保留手改 handler 的额外键（合并而非整对象替换）", async () => {
    hooksUserBridge.mockResolvedValue({
      status: 200,
      body: {
        hooks: { PostToolUse: [{ matcher: "Write", hooks: [
          { type: "command", command: "echo hi", custom: "keep" },
        ] }] },
        state: {},
      },
    });
    stubBridge();
    renderPage();
    const postSection = (await screen.findByRole("heading", { name: "PostToolUse" }))
      .closest("section") as HTMLElement;
    await userEvent.click(within(postSection).getByRole("button", { name: "编辑钩子 echo hi" }));
    const dialog = await screen.findByRole("dialog");
    const commandInput = within(dialog).getByRole("textbox", { name: "命令" });
    await userEvent.clear(commandInput);
    await userEvent.type(commandInput, "echo edited");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(hooksUserSaveBridge).toHaveBeenCalled());
    const handler = hooksUserSaveBridge.mock.calls[0][0].hooks.PostToolUse[0].hooks[0];
    expect(handler.command).toBe("echo edited");
    expect(handler.custom).toBe("keep");
  });

  it("扩展事件按生命周期序分组并进入表单事件选项", async () => {
    expect(HOOK_EVENT_ORDER).toEqual([
      "SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest",
      "PostToolUse", "PostToolUseFailure", "PreCompact", "PostCompact",
      "Stop", "StopFailure", "Interrupt", "SessionEnd", "Notification",
      "PreModelSwitch", "PostModelSwitch",
    ]);
    const baseHandler = userRow.events[0].handlers[0];
    const extendedRow = {
      ...userRow,
      events: [
        ...userRow.events,
        { event: "Notification", count: 1, handlers: [{ ...baseHandler, command: "echo notify" }] },
        { event: "PreModelSwitch", count: 1, handlers: [{ ...baseHandler, command: "echo pre-switch" }] },
      ],
    };
    hooksBridge.mockResolvedValue({
      status: 200, body: { hooks: [extendedRow, pluginRow], skipped: [] },
    });
    stubBridge();
    renderPage();
    expect(await screen.findByRole("heading", { name: "Notification" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "PreModelSwitch" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "新增钩子" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("combobox", { name: "事件" }));
    expect(await screen.findByRole("option", { name: "PermissionRequest" })).toBeInTheDocument();
  });

  it("exec 形态相对路径越界展示字段级错误（与服务端同规则）", async () => {
    stubBridge();
    renderPage();
    await screen.findByRole("heading", { name: "PostToolUse" });
    await userEvent.click(screen.getByRole("button", { name: "新增钩子" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "命令" }), "./../evil");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "参数" }), "x");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    expect(await within(dialog).findByText(/相对路径须留在 hooks 目录内/)).toBeInTheDocument();
    expect(hooksUserSaveBridge).not.toHaveBeenCalled();
  });
});