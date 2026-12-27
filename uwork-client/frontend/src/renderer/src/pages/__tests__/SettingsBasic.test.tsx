import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../Settings";
import { chatDisplayStore } from "../../chatDisplayStore";
import type { SettingsSectionId } from "../../components/SettingsNav";

function renderSettings(section: SettingsSectionId) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><Settings section={section} /></MemoryRouter>
    </QueryClientProvider>,
  );
}

function shortcutsView() {
  return {
    send_mode: "enter" as const,
    commands: [
      { id: "task.new", label: "新建任务", scope: "global" as const, defaultKeys: "Mod+N", keys: "Mod+N", enabled: true, customized: false },
      { id: "settings.open", label: "打开设置", scope: "global" as const, defaultKeys: "Mod+,", keys: "Mod+P", enabled: true, customized: true },
    ],
    conflicts: [],
  };
}

afterEach(() => {
  chatDisplayStore.setExpandRunningDetail(false);
  vi.unstubAllGlobals();
});

describe("设置中心基础页行式整改", () => {
  it("通用页为窗口与启动、对话两分区，无版本区块", async () => {
    vi.stubGlobal("uwork", {
      basic: {
        getGeneral: vi.fn(async () => ({
          close_action: "background",
          close_hint_seen: false,
          open_at_login: { enabled: false, supported: false, requires_approval: false },
          app_version: "1.0.0",
        })),
        setCloseAction: vi.fn(async () => ({})),
        setOpenAtLogin: vi.fn(async () => ({})),
      },
    });
    renderSettings("general");
    expect(await screen.findByText("关闭窗口时")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent)).toEqual(["窗口与启动", "对话"]);
    expect(screen.getByRole("combobox", { name: "关闭窗口时" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "开机自动启动" })).toBeDisabled();
    expect(screen.getByText(/开发运行形态不写入系统启动项/)).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "执行时自动展开详情" })).not.toBeChecked();
    expect(screen.queryByTestId("general-version")).not.toBeInTheDocument();
  });

  it("对话展示设置默认关闭，切换即时生效并调用主进程持久化；失败回滚并提示", async () => {
    const setChatDisplay = vi.fn(async (payload: { expand_running_detail: boolean }) => {
      if (payload.expand_running_detail) throw new Error("写盘失败");
      return payload;
    });
    vi.stubGlobal("uwork", {
      basic: {
        getGeneral: vi.fn(async () => ({
          close_action: "background",
          close_hint_seen: false,
          open_at_login: { enabled: false, supported: false, requires_approval: false },
          app_version: "1.0.0",
        })),
        setCloseAction: vi.fn(async () => ({})),
        setOpenAtLogin: vi.fn(async () => ({})),
      },
      settings: {
        getChatDisplay: vi.fn(async () => ({ expand_running_detail: false })),
        setChatDisplay,
      },
    });
    renderSettings("general");
    const toggle = await screen.findByRole("switch", { name: "执行时自动展开详情" });
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    await waitFor(() => expect(setChatDisplay).toHaveBeenCalledWith({ expand_running_detail: true }));
    // 保存失败回滚到关闭并给出可重试行内错误
    expect(await screen.findByText("对话设置保存失败，请重试。")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "执行时自动展开详情" })).not.toBeChecked();
    expect(chatDisplayStore.getExpandRunningDetail()).toBe(false);
  });

  it("通知页分区与逐行开关，免打扰开关选完即存", async () => {
    const setNotifications = vi.fn(async () => ({}));
    vi.stubGlobal("uwork", {
      basic: {
        getNotifications: vi.fn(async () => ({
          enabled: true,
          enabled_types: ["task_completed"],
          dnd_window: null,
          supported: true,
        })),
        setNotifications,
        testNotification: vi.fn(async () => ({ delivered: true })),
      },
    });
    renderSettings("notifications");
    expect(await screen.findByRole("switch", { name: "通知总开关" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "任务完成" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "任务失败" })).not.toBeChecked();
    expect(screen.getByLabelText("免打扰开始时间")).toBeDisabled();
    await userEvent.click(screen.getByRole("switch", { name: "任务失败" }));
    await waitFor(() => expect(setNotifications).toHaveBeenCalledWith({ enabled_types: ["task_completed", "task_failed"] }));
    setNotifications.mockClear();
    await userEvent.click(screen.getByRole("switch", { name: "启用免打扰" }));
    await waitFor(() => expect(setNotifications).toHaveBeenCalledWith({ dnd_window: { start: "22:00", end: "08:00" } }));
  });

  it("测试通知未投递映射为用户语言，不回显内部原因码", async () => {
    const testNotification = vi.fn()
      .mockResolvedValueOnce({ delivered: false, reason: "dnd" })
      .mockResolvedValueOnce({ delivered: false, reason: "weird_reason" });
    vi.stubGlobal("uwork", {
      basic: {
        getNotifications: vi.fn(async () => ({
          enabled: true,
          enabled_types: ["task_completed"],
          dnd_window: null,
          supported: true,
        })),
        setNotifications: vi.fn(async () => ({})),
        testNotification,
      },
    });
    renderSettings("notifications");
    await userEvent.click(await screen.findByRole("button", { name: /发送测试通知/ }));
    expect(await screen.findByText("测试通知未投递：当前处于免打扰时段。")).toBeInTheDocument();
    expect(screen.queryByText(/dnd/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /发送测试通知/ }));
    expect(await screen.findByText("测试通知未投递：暂时无法投递系统通知。")).toBeInTheDocument();
    expect(screen.queryByText(/weird_reason/)).toBeNull();
  });

  it("免打扰起止不能相同：非法值行内报错且不落盘", async () => {
    let current: {
      enabled: boolean;
      enabled_types: string[];
      dnd_window: { start: string; end: string } | null;
      supported: boolean;
    } = {
      enabled: true,
      enabled_types: ["task_completed"],
      dnd_window: { start: "22:00", end: "08:00" },
      supported: true,
    };
    const setNotifications = vi.fn(async (payload: { dnd_window?: { start: string; end: string } | null }) => {
      if (payload.dnd_window !== undefined) current = { ...current, dnd_window: payload.dnd_window };
      return current;
    });
    vi.stubGlobal("uwork", {
      basic: {
        getNotifications: vi.fn(async () => current),
        setNotifications,
        testNotification: vi.fn(async () => ({ delivered: true })),
      },
    });
    renderSettings("notifications");
    const endInput = await screen.findByLabelText("免打扰结束时间");
    await userEvent.clear(endInput);
    await userEvent.type(endInput, "22:00");
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("免打扰起止时间不能相同。")).toBeInTheDocument();
    expect(setNotifications).not.toHaveBeenCalled();
    await userEvent.clear(endInput);
    await userEvent.type(endInput, "09:00");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(setNotifications).toHaveBeenCalledWith({
      dnd_window: { start: "22:00", end: "09:00" },
    }));
  });

  it("快捷键改键弹窗单条保存并保留其他自定义键", async () => {
    const setShortcuts = vi.fn(async () => shortcutsView());
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => shortcutsView()),
        setShortcuts,
        resetShortcut: vi.fn(async () => shortcutsView()),
        resetShortcuts: vi.fn(async () => shortcutsView()),
      },
    });
    renderSettings("shortcuts");
    expect(await screen.findByText("已自定义 1 项")).toBeInTheDocument();
    await screen.findByTestId("shortcut-task.new");
    const row = screen.getByTestId("shortcut-task.new");
    await userEvent.click(within(row).getByRole("button", { name: "设置新建任务的快捷键" }));
    const dialog = await screen.findByRole("dialog", { name: "设置「新建任务」快捷键" });
    await userEvent.keyboard("{Control>}k{/Control}");
    const keyRows = dialog.querySelectorAll(".uw-shortcuts-edit-keys");
    expect(within(keyRows[0] as HTMLElement).getByText("Ctrl")).toBeInTheDocument();
    expect(within(keyRows[0] as HTMLElement).getByText("N")).toBeInTheDocument();
    expect(within(keyRows[1] as HTMLElement).getByText("Ctrl")).toBeInTheDocument();
    expect(within(keyRows[1] as HTMLElement).getByText("K")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(setShortcuts).toHaveBeenCalledWith({
      overrides: { "settings.open": "Mod+P", "task.new": "Ctrl+K" },
      send_mode: "enter",
    }));
  });

  it("按当前平台默认键录入不产生自定义覆盖", async () => {
    const setShortcuts = vi.fn(async () => shortcutsView());
    const view = {
      send_mode: "enter" as const,
      commands: [
        { id: "task.new", label: "新建任务", scope: "global" as const, defaultKeys: "Mod+N", keys: "Mod+N", enabled: true, customized: false },
      ],
      conflicts: [],
    };
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => view),
        setShortcuts,
        resetShortcut: vi.fn(async () => view),
        resetShortcuts: vi.fn(async () => view),
      },
    });
    renderSettings("shortcuts");
    const row = await screen.findByTestId("shortcut-task.new");
    await userEvent.click(within(row).getByRole("button", { name: "设置新建任务的快捷键" }));
    const dialog = await screen.findByRole("dialog", { name: "设置「新建任务」快捷键" });
    await userEvent.keyboard("{Control>}n{/Control}");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(setShortcuts).toHaveBeenCalledWith({
      overrides: {},
      send_mode: "enter",
    }));
  });

  it("macOS Option 组合录入按物理键位记录，不受字符变换影响", async () => {
    const originalUA = window.navigator.userAgent;
    const view = {
      send_mode: "enter" as const,
      commands: [
        { id: "task.new", label: "新建任务", scope: "global" as const, defaultKeys: "Mod+N", keys: "Mod+N", enabled: true, customized: false },
      ],
      conflicts: [],
    };
    const setShortcuts = vi.fn(async () => view);
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => view),
        setShortcuts,
        resetShortcut: vi.fn(async () => view),
        resetShortcuts: vi.fn(async () => view),
      },
    });
    try {
      Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
      renderSettings("shortcuts");
      const row = await screen.findByTestId("shortcut-task.new");
      await userEvent.click(within(row).getByRole("button", { name: "设置新建任务的快捷键" }));
      const dialog = await screen.findByRole("dialog", { name: "设置「新建任务」快捷键" });
      const capture = dialog.querySelector(".uw-shortcuts-edit-capture") as HTMLElement;
      fireEvent.keyDown(capture, { key: "Dead", code: "KeyE", altKey: true, metaKey: true });
      const keyRows = dialog.querySelectorAll(".uw-shortcuts-edit-keys");
      const draftRow = keyRows[1] as HTMLElement;
      expect(within(draftRow).getByText("⌘")).toBeInTheDocument();
      expect(within(draftRow).getByText("⌥")).toBeInTheDocument();
      expect(within(draftRow).getByText("E")).toBeInTheDocument();
      await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
      await waitFor(() => expect(setShortcuts).toHaveBeenCalledWith({
        overrides: { "task.new": "Alt+Meta+E" },
        send_mode: "enter",
      }));
    } finally {
      Object.defineProperty(window.navigator, "userAgent", { value: originalUA, configurable: true });
    }
  });

  it("快捷键展示按平台区分：macOS 用符号，Windows 用 Ctrl/Alt 与方向箭头", async () => {
    const originalUA = window.navigator.userAgent;
    const view = {
      send_mode: "enter" as const,
      commands: [
        { id: "sidebar.toggle", label: "折叠/展开侧栏", scope: "global" as const, defaultKeys: "Mod+B", keys: "Mod+B", enabled: true, customized: false },
        { id: "navigation.back", label: "后退", scope: "global" as const, defaultKeys: "Alt+Left", keys: "Alt+Left", enabled: true, customized: false },
      ],
      conflicts: [],
    };
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => view),
        setShortcuts: vi.fn(async () => view),
        resetShortcut: vi.fn(async () => view),
        resetShortcuts: vi.fn(async () => view),
      },
    });
    try {
      Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
      const mac = renderSettings("shortcuts");
      const macRow = await screen.findByTestId("shortcut-sidebar.toggle");
      expect(within(macRow).getByText("⌘")).toBeInTheDocument();
      expect(within(macRow).getByText("B")).toBeInTheDocument();
      const macBack = screen.getByTestId("shortcut-navigation.back");
      expect(within(macBack).getByText("⌥")).toBeInTheDocument();
      expect(within(macBack).getByText("←")).toBeInTheDocument();
      mac.unmount();

      Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0)", configurable: true });
      renderSettings("shortcuts");
      const winRow = await screen.findByTestId("shortcut-sidebar.toggle");
      expect(within(winRow).getByText("Ctrl")).toBeInTheDocument();
      expect(within(winRow).getByText("B")).toBeInTheDocument();
      const winBack = screen.getByTestId("shortcut-navigation.back");
      expect(within(winBack).getByText("Alt")).toBeInTheDocument();
      expect(within(winBack).getByText("←")).toBeInTheDocument();
    } finally {
      Object.defineProperty(window.navigator, "userAgent", { value: originalUA, configurable: true });
    }
  });

  it("快捷键单条保存失败时弹窗内提示并保留旧键位", async () => {
    const setShortcuts = vi.fn().mockRejectedValue(new Error("快捷键冲突：Ctrl+K（新建任务、打开设置）"));
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => shortcutsView()),
        setShortcuts,
        resetShortcut: vi.fn(async () => shortcutsView()),
        resetShortcuts: vi.fn(async () => shortcutsView()),
      },
    });
    renderSettings("shortcuts");
    await screen.findByTestId("shortcut-task.new");
    const row = screen.getByTestId("shortcut-task.new");
    await userEvent.click(within(row).getByRole("button", { name: "设置新建任务的快捷键" }));
    const dialog = await screen.findByRole("dialog", { name: "设置「新建任务」快捷键" });
    await userEvent.keyboard("{Control>}k{/Control}");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    expect(await within(dialog).findByText(/快捷键冲突：Ctrl\+K/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /取\s*消/ }));
    expect(within(row).getByText("N")).toBeInTheDocument();
  });

  it("快捷键清除与恢复默认点击立即生效", async () => {
    const setShortcuts = vi.fn(async () => shortcutsView());
    const resetShortcut = vi.fn(async () => shortcutsView());
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts: vi.fn(async () => shortcutsView()),
        setShortcuts,
        resetShortcut,
        resetShortcuts: vi.fn(async () => shortcutsView()),
      },
    });
    renderSettings("shortcuts");
    await screen.findByTestId("shortcut-settings.open");
    const row = screen.getByTestId("shortcut-settings.open");
    await userEvent.click(within(row).getByRole("button", { name: "清除" }));
    await waitFor(() => expect(setShortcuts).toHaveBeenCalledWith({
      overrides: { "settings.open": null },
      send_mode: "enter",
    }));
    await userEvent.click(within(row).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(resetShortcut).toHaveBeenCalledWith("settings.open"));
  });

  it("快捷键 mutation 与列表刷新进行中时禁用全部操作", async () => {
    let resolveSave: (view: ReturnType<typeof shortcutsView>) => void = () => {};
    const savePromise = new Promise<ReturnType<typeof shortcutsView>>((resolve) => {
      resolveSave = resolve;
    });
    let resolveReload: (view: ReturnType<typeof shortcutsView>) => void = () => {};
    const reloadPromise = new Promise<ReturnType<typeof shortcutsView>>((resolve) => {
      resolveReload = resolve;
    });
    const setShortcuts = vi.fn(() => savePromise);
    const resetShortcut = vi.fn(async () => shortcutsView());
    const getShortcuts = vi.fn()
      .mockResolvedValueOnce(shortcutsView())
      .mockImplementationOnce(() => reloadPromise);
    vi.stubGlobal("uwork", {
      basic: {
        getShortcuts,
        setShortcuts,
        resetShortcut,
        resetShortcuts: vi.fn(async () => shortcutsView()),
      },
    });
    renderSettings("shortcuts");
    const row = await screen.findByTestId("shortcut-settings.open");
    expect(screen.getByRole("combobox", { name: "发送方式" })).toBeEnabled();
    await userEvent.click(within(row).getByRole("button", { name: "清除" }));
    expect(setShortcuts).toHaveBeenCalledTimes(1);
    expect(within(row).getByRole("button", { name: "设置打开设置的快捷键" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "清除" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "恢复默认" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "发送方式" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部恢复默认" })).toBeDisabled();
    await userEvent.click(within(row).getByRole("button", { name: "恢复默认" }));
    expect(resetShortcut).not.toHaveBeenCalled();
    await act(async () => {
      resolveSave(shortcutsView());
    });
    await waitFor(() => expect(getShortcuts).toHaveBeenCalledTimes(2));
    expect(within(row).getByRole("button", { name: "清除" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "全部恢复默认" })).toBeDisabled();
    await userEvent.click(within(row).getByRole("button", { name: "清除" }));
    expect(setShortcuts).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveReload(shortcutsView());
    });
    await waitFor(() =>
      expect(within(row).getByRole("button", { name: "设置打开设置的快捷键" })).toBeEnabled());
    expect(screen.getByRole("combobox", { name: "发送方式" })).toBeEnabled();
  });

  it("存储页上区应用数据、下区新任务默认位置", async () => {
    vi.stubGlobal("uwork", {
      basic: {
        getStorage: vi.fn(async () => ({
          default_base_path: "/Users/me/Documents/UWork",
          is_default: true,
          application_data_path: "/Users/me/Library/Application Support/uwork",
          data_root: "/Users/me/Library/Application Support/uwork",
          usage: { path: "/Users/me/Documents/UWork", bytes: 0, files: 0, directories: 0, exists: false },
          application_usage: { path: "/tmp/app", bytes: 1024, files: 2, directories: 1, exists: true },
        })),
        chooseDefaultDirectory: vi.fn(async () => ({})),
        resetDefaultDirectory: vi.fn(async () => ({})),
        openDirectory: vi.fn(async () => ({})),
      },
    });
    renderSettings("storage");
    expect(await screen.findByTestId("storage-app-path")).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 }).map((node) => node.textContent)).toEqual([
      "应用数据",
      "新任务默认文件位置",
    ]);
    expect(screen.getByTestId("storage-default-path")).toHaveTextContent("/Users/me/Documents/UWork");
  });
});
