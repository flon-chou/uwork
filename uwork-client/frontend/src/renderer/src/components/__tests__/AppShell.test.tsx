// 应用外壳（3.1/3.2 修复回归）：侧栏两组会话/空间列表（US-CLI-16）＋设置入口
// 在底部个人信息行（2026-11-23 用户裁定）＋「工作空间」不再作导航项。

import { readFileSync } from "node:fs";
import path from "node:path";
import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell, sidebarToggleLeft } from "../AppShell";
import { AttachmentPanelProvider, useAttachmentPanel } from "../attachmentPanelStore";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
}

function renderShell(route = "/chat", initialEntries?: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries ?? [route]}>
        <Routes>
          <Route path="*" element={<AppShell><p>页面</p></AppShell>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient: client };
}

const listSessions = vi.fn(() =>
  Promise.resolve({
    status: 200,
    by_session: [{ session_id: "sess-a", agent_id: "agent-1", name: "通知口径整理", updated_at: "2026-11-24T07:00:00Z", status: "idle", model: "model-a" }],
    spaces: [
      {
        space_id: "sp-work",
        name: "公文整理",
        icon: "doc",
        color: "seal",
        sessions: [{ session_id: "sess-b", agent_id: "agent-1", name: "纪要提取", updated_at: "2026-11-24T07:01:00Z", status: "idle", model: "model-a" }],
      },
    ],
  }),
);

beforeEach(() => {
  listSessions.mockClear();
  listSessions.mockImplementation(() =>
    Promise.resolve({
      status: 200,
      by_session: [{ session_id: "sess-a", agent_id: "agent-1", name: "通知口径整理", updated_at: "2026-11-24T07:00:00Z", status: "idle", model: "model-a" }],
      spaces: [
        {
          space_id: "sp-work",
          name: "公文整理",
          icon: "doc",
          color: "seal",
          sessions: [{ session_id: "sess-b", agent_id: "agent-1", name: "纪要提取", updated_at: "2026-11-24T07:01:00Z", status: "idle", model: "model-a" }],
        },
      ],
    }),
  );
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
  vi.stubGlobal("uwork", {
    auth: { logout: () => Promise.resolve({ logged_out: true, remote_confirmed: true }) },
    app: { dataRoot: () => Promise.resolve("/tmp/uwork") },
    org: { me: () => ok({}) },
    billing: {
      balance: () => ok({ account_id: "acct-1", balance: "0", lots: [] }),
      subscription: () => Promise.resolve({ status: 404, body: {} }),
      plans: () => Promise.resolve({ status: 200, body: [] as unknown as Record<string, unknown> }),
      ledger: () => ok({ page: 0, size: 20, total: 0, items: [] }),
    },
    settings: {
      getSidebarCollapsed: () => Promise.resolve({ collapsed: false }),
      setSidebarCollapsed: vi.fn().mockImplementation(async (collapsed: boolean) => ({ collapsed })),
      getAppearance: () => Promise.resolve({ selection: "system" as const }),
      setAppearance: vi.fn().mockResolvedValue({ mode: "dark" }),
    },
    window: {
      isFullScreen: () => Promise.resolve(false),
      onFullscreenChanged: () => () => {},
    },
    chat: { listSessions },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("外壳分层", () => {
  it("主卡与底层窗口使用不同表面配方", () => {
    const { container } = renderShell();
    const shell = container.querySelector(".uw-shell") as HTMLElement;
    const main = container.querySelector(".uw-main") as HTMLElement;
    expect(shell).toHaveClass("uw-recipe-shell");
    expect(main).toHaveClass("uw-main", "uw-recipe-canvas");

    const recipes = readFileSync(
      path.join(process.cwd(), "src/renderer/src/theme/recipes.css"),
      "utf8",
    );
    expect(recipes).toMatch(/\.uw-recipe-shell\s*\{[^}]*background:\s*var\(--uw-bg-sidebar\)/s);
    // 聊天卡平铺容器色：与任务监控/停靠区同一背景 Token，禁氛围渐变（会形成环带与明暗差）
    expect(recipes).toMatch(/\.uw-recipe-canvas\s*\{[^}]*background:\s*var\(--uw-bg-container\)/s);
    expect(recipes).not.toMatch(/--uw-ambient-field/);
  });

  it("主卡使用八像素缝隙、十六像素圆角与柔和投影，设置页靠左通栏", () => {
    const css = readFileSync(
      path.join(process.cwd(), "src/renderer/src/components/shell.css"),
      "utf8",
    );
    expect(css).toMatch(/\.uw-main\s*\{[^}]*margin:\s*var\(--uw-space-1\);[^}]*border:\s*1px solid var\(--uw-border-subtle\);[^}]*border-radius:\s*var\(--uw-radius-xl\);[^}]*box-shadow:\s*none/s);
    expect(css).toMatch(/\.uw-page-inner-narrow\s*\{[^}]*max-width:\s*1080px;[^}]*margin:\s*0;/s);
  });
});

describe("切换钮避让", () => {
  it("macOS 非全屏留 84px，全屏落到原红点位置 16px", () => {
    expect(sidebarToggleLeft(true, false)).toBe(84);
    expect(sidebarToggleLeft(true, true)).toBe(16);
    expect(sidebarToggleLeft(false, false)).toBe(12);
  });

  it("官方全屏事件推送驱动锚点 84↔16 切换", async () => {
    const push: Array<(value: boolean) => void> = [];
    vi.stubGlobal("uwork", {
      ...window.uwork,
      window: {
        isFullScreen: () => Promise.resolve(false),
        onFullscreenChanged: (cb: (value: boolean) => void) => {
          push.push(cb);
          return () => {};
        },
      },
    });
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    const shell = screen.getByLabelText("侧栏").parentElement;
    expect(shell?.style.getPropertyValue("--uw-toggle-left")).toBe("84px");
    for (const cb of push) cb(true);
    await waitFor(() => expect(shell?.style.getPropertyValue("--uw-toggle-left")).toBe("16px"));
    for (const cb of push) cb(false);
    await waitFor(() => expect(shell?.style.getPropertyValue("--uw-toggle-left")).toBe("84px"));
  });
});

describe("进入会话口径（复核修复）", () => {
  // 2026-11-30 裁定：新建任务是动作钮，任何路由都不呈常驻选中态
  it.each(["/", "/chat", "/chat/sess-a/agent-1"])("%s 渲染新建任务行且无常驻选中态", async (route) => {
    renderShell(route);
    expect(await screen.findByRole("button", { name: /新建任务/ })).not.toHaveClass("uw-newchat-current");
  });

  it("「新建任务」只进入聊天工作台草稿视图，不预建会话", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: /新建任务/ }));
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent("/chat"),
      { timeout: 5000 },
    );
  });

  it("⌘N 只进入聊天工作台草稿视图，不预建会话", async () => {
    renderShell("/settings/workspaces");
    await userEvent.keyboard("{Meta>}n{/Meta}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
  });

  it("内核不可达时列表显示不可用与重试，不伪装成空态", async () => {
    listSessions.mockImplementationOnce(() =>
      Promise.resolve({ status: 503, by_session: [], spaces: [], detail: "内核未启动或不可达" }),
    );
    renderShell();
    const tree = await screen.findByLabelText("会话与空间列表");
    expect(await within(tree).findByText(/会话列表暂不可用/)).toBeInTheDocument();
    expect(tree.querySelector(".uw-group-empty")).toBeNull();
    await userEvent.click(within(tree).getByRole("button", { name: "重试" }));
    expect(await within(tree).findByText("通知口径整理")).toBeInTheDocument();
  });
});

describe("侧栏折叠（US-CLI-16）", () => {
  it("折叠到 0 宽并持久化，常驻切换钮原位恢复", async () => {
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    const collapse = screen.getByRole("button", { name: "折叠侧栏" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(collapse);
    const sidebar = screen.getByLabelText("侧栏");
    expect(sidebar).toHaveAttribute("data-collapsed", "true");
    expect(sidebar).toHaveAttribute("aria-hidden", "true");
    expect(window.uwork.settings.setSidebarCollapsed).toHaveBeenCalledWith(true);
    // 同一 DOM 按钮两态常驻：仅图标与可访问名切换，焦点自然保留
    const expand = screen.getByRole("button", { name: "展开侧栏" });
    expect(expand).toBe(collapse);
    expect(expand).toHaveAttribute("aria-expanded", "false");
    expect(expand).toHaveFocus();
    await userEvent.click(expand);
    await waitFor(() => expect(sidebar).toHaveAttribute("data-collapsed", "false"));
    expect(window.uwork.settings.setSidebarCollapsed).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.getByRole("button", { name: "折叠侧栏" })).toHaveFocus());
  });

  it("键盘 Enter 折叠、Space 展开且焦点保留在同一按钮", async () => {
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    const collapse = screen.getByRole("button", { name: "折叠侧栏" });
    collapse.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByLabelText("侧栏")).toHaveAttribute("data-collapsed", "true"));
    expect(screen.getByRole("button", { name: "展开侧栏" })).toHaveFocus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(screen.getByLabelText("侧栏")).toHaveAttribute("data-collapsed", "false"));
    await waitFor(() => expect(screen.getByRole("button", { name: "折叠侧栏" })).toHaveFocus());
  });

  it("切换钮位于主内容之后，避免被后续拖拽页头覆盖", async () => {
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    await userEvent.click(screen.getByRole("button", { name: "折叠侧栏" }));
    const expand = screen.getByRole("button", { name: "展开侧栏" });
    const content = document.querySelector(".uw-app-dock");
    expect(content).not.toBeNull();
    expect(content?.nextElementSibling).toBe(expand);
  });

  it("mac 折叠态：壳层携带切换钮锚点且可点击恢复", async () => {
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    Object.defineProperty(window, "outerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "outerHeight", { value: 800, configurable: true });
    Object.defineProperty(window.screen, "availWidth", { value: 1440, configurable: true });
    Object.defineProperty(window.screen, "availHeight", { value: 900, configurable: true });
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    const shell = screen.getByLabelText("侧栏").parentElement;
    expect(shell?.style.getPropertyValue("--uw-toggle-left")).toBe("84px");
    await userEvent.click(screen.getByRole("button", { name: "折叠侧栏" }));
    expect(screen.getByLabelText("侧栏")).toHaveAttribute("data-collapsed", "true");
    await userEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
    await waitFor(() =>
      expect(screen.getByLabelText("侧栏")).toHaveAttribute("data-collapsed", "false"));
  });

  it("折叠态避让覆盖其余滚动页与设置页容器，设置页页头不重复加内边距", () => {
    const css = readFileSync(
      path.join(process.cwd(), "src/renderer/src/components/shell.css"),
      "utf8",
    );
    expect(css).toMatch(
      /\.uw-shell\[data-collapsed="true"\] \.uw-chat-head,\s*\.uw-shell\[data-collapsed="true"\] \.uw-page:not\(\.uw-settings-page\) \.uw-page-head,\s*\.uw-shell\[data-collapsed="true"\] \.uw-settings-page \{[^}]*padding-left:/s,
    );
  });
});

describe("设置中心外壳", () => {
  it("设置路由切换左栏导航，不渲染会话列表、新建任务与底部账户行", async () => {
    renderShell("/settings/models");
    expect(await screen.findByRole("navigation", { name: "设置导航" })).toBeInTheDocument();
    expect(screen.queryByLabelText("会话与空间列表")).toBeNull();
    expect(screen.queryByRole("button", { name: /新建任务/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "账户菜单" })).toBeNull();
    expect(screen.queryByRole("button", { name: "我的用量" })).toBeNull();
    expect(screen.queryByRole("link", { name: "设置" })).toBeNull();
  });

  it("返回应用回到进入设置前的路由", async () => {
    renderShell("/chat");
    await userEvent.click(await screen.findByRole("link", { name: "设置" }));
    await screen.findByRole("navigation", { name: "设置导航" });
    await userEvent.click(screen.getByRole("button", { name: "返回应用" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
  });
});

describe("主卡错误边界作用域", () => {
  it("聊天路径变化不重建错误边界子树", async () => {
    let mounts = 0;
    function ChatSubtree() {
      const navigate = useNavigate();
      const location = useLocation();
      useEffect(() => {
        mounts += 1;
      }, []);
      return (
        <>
          <span data-testid="chat-probe-path">{location.pathname}</span>
          <button
            type="button"
            onClick={() => navigate("/chat/sess-a/agent-1", { replace: true })}
          >
            进入会话
          </button>
        </>
      );
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/chat"]}>
          <Routes>
            <Route path="*" element={<AppShell><ChatSubtree /></AppShell>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "进入会话" });
    expect(mounts).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: "进入会话" }));
    await waitFor(() =>
      expect(screen.getByTestId("chat-probe-path")).toHaveTextContent("/chat/sess-a/agent-1"));
    expect(mounts).toBe(1);
  });

  it("设置路由切换重置错误边界并从错误态恢复", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    function SettingsSubtree() {
      const location = useLocation();
      if (location.pathname === "/settings/general") throw new Error("设置页渲染失败");
      return <p>设置内容已恢复</p>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/settings/general"]}>
          <Routes>
            <Route path="*" element={<AppShell><SettingsSubtree /></AppShell>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      expect(await screen.findByText("设置页暂时无法显示")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("link", { name: "模型" }));
      expect(await screen.findByText("设置内容已恢复")).toBeInTheDocument();
      expect(screen.queryByText("设置页暂时无法显示")).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("非聊天非设置页使用中性兜底文案，路由切换后重置错误边界", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    function PageSubtree() {
      const location = useLocation();
      if (location.pathname === "/knowledge") throw new Error("页面渲染失败");
      return <p>页面内容已恢复</p>;
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/knowledge"]}>
          <Routes>
            <Route path="*" element={<AppShell><PageSubtree /></AppShell>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      expect(await screen.findByText("页面暂时无法显示")).toBeInTheDocument();
      expect(screen.queryByText("对话暂时无法显示")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "返回新会话" })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("link", { name: /扩展能力/ }));
      expect(await screen.findByText("页面内容已恢复")).toBeInTheDocument();
      expect(screen.queryByText("页面暂时无法显示")).not.toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("外壳导航（Q6/Q13）", () => {
  it("底部三项平铺锚定，无分组标题与概览；计费入口不在导航", async () => {
    renderShell();
    const nav = screen.getByLabelText("主导航");
    expect(await screen.findByRole("link", { name: /知识库/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /工作空间/ })).toBeNull();
    for (const label of ["专家", "扩展能力", "知识库"]) {
      expect(withinNav(nav, label)).toBe(true);
    }
    expect(withinNav(nav, "计费与套餐")).toBe(false);
    expect(withinNav(nav, "概览")).toBe(false);
    expect(withinNav(nav, "工作空间")).toBe(false);
    expect(nav.querySelector(".uw-nav-group-label")).toBeNull();
  });

  it("设置齿轮仍在底部账户行，账户菜单与用量入口可达", async () => {
    renderShell();
    const settings = await screen.findByRole("link", { name: "设置" });
    expect(settings.closest(".uw-side-foot")).not.toBeNull();
    expect(await screen.findByRole("button", { name: "账户菜单" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "我的用量" })).toBeInTheDocument();
  });
});

describe("快捷键补齐（主导航与工作面）", () => {
  it("Ctrl+1/2/3 直达主导航，Ctrl+Tab 按主导航顺序循环", async () => {
    renderShell("/chat");
    await screen.findByLabelText("会话与空间列表");
    await userEvent.keyboard("{Control>}1{/Control}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/experts"));
    await userEvent.keyboard("{Control>}2{/Control}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/capabilities"));
    await userEvent.keyboard("{Control>}3{/Control}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/knowledge"));
    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/experts"));
    await userEvent.keyboard("{Control>}{Tab}{/Control}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/capabilities"));
  });

  it("Alt+1 切换到侧栏首个可见任务", async () => {
    renderShell("/experts");
    await screen.findByText("纪要提取");
    await userEvent.keyboard("{Alt>}1{/Alt}");
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent("/chat/sess-b/agent-1"));
  });

  it("设置页不可执行的任务切换命令不抢按键", async () => {
    renderShell("/settings/general");
    await screen.findByText("页面");
    const event = new KeyboardEvent("keydown", {
      key: "1", code: "Digit1", altKey: true, bubbles: true, cancelable: true,
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
  });

  it("任务页工作面快捷键打开工作区文件/浏览器并切换全屏，收起后全屏复位", async () => {
    const originalUA = window.navigator.userAgent;
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    function DockProbe() {
      const store = useAttachmentPanel();
      const state = [store.dockHidden, store.fullscreen, store.browserOpen, store.activeKey ?? "none"].join("|");
      return (
        <>
          <span data-testid="dock-probe">{state}</span>
          <span data-testid="dock-pages">{store.browser.pages.length}</span>
        </>
      );
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(
        <QueryClientProvider client={client}>
          <AttachmentPanelProvider>
            <MemoryRouter initialEntries={["/chat/sess-a/agent-1"]}>
              <Routes>
                <Route path="*" element={<AppShell><DockProbe /></AppShell>} />
              </Routes>
            </MemoryRouter>
          </AttachmentPanelProvider>
        </QueryClientProvider>,
      );
      await screen.findByTestId("dock-probe");
      expect(screen.getByTestId("dock-probe")).toHaveTextContent("true|false|false|home");
      await userEvent.keyboard("{Meta>}{Alt>}e{/Alt}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-probe")).toHaveTextContent("false|false|false|home"));
      await userEvent.keyboard("{Meta>}{Alt>}t{/Alt}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-probe")).toHaveTextContent("false|false|true|browser"));
      expect(screen.getByTestId("dock-pages")).toHaveTextContent("1");
      // 浏览器已打开时再次触发不重复新建网页标签
      await userEvent.keyboard("{Meta>}{Alt>}t{/Alt}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-pages")).toHaveTextContent("1"));
      await userEvent.keyboard("{Meta>}{Alt>}f{/Alt}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-probe")).toHaveTextContent("false|true|true|browser"));
      await userEvent.keyboard("{Meta>}{Alt>}f{/Alt}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-probe")).toHaveTextContent("false|false|true|browser"));
      await userEvent.keyboard("{Meta>}{Shift>}b{/Shift}{/Meta}");
      await waitFor(() => expect(screen.getByTestId("dock-probe")).toHaveTextContent("true|false|true|browser"));
    } finally {
      Object.defineProperty(window.navigator, "userAgent", { value: originalUA, configurable: true });
    }
  });
});

describe("新建任务导航行与折叠避让（client-ui §2）", () => {
  it("品牌行提供与导航同宽的图标位", () => {
    renderShell();
    const slot = document.querySelector(".uw-brand-slot");
    expect(slot).not.toBeNull();
    // 16px 图标槽用紧凑视框的品牌标识（U 形主体＋菱形核心），不再用字母占位
    expect(slot?.querySelector("svg.uw-brand-logo")).not.toBeNull();
  });

  it("新建任务是普通导航行并带对话气泡加号图标与快捷键提示", () => {
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    renderShell();
    const btn = screen.getByRole("button", { name: /新建任务/ });
    expect(btn.textContent).toContain("⌘ N");
  });

  it("新建任务快捷键提示跟随生效表：改键同步、清空隐藏", async () => {
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    const shortcuts = (keys: string | null) => ({
      send_mode: "enter" as const,
      commands: [{
        id: "task.new", label: "新建任务", scope: "global" as const,
        defaultKeys: "Mod+N", keys, enabled: keys !== null, customized: true,
      }],
      conflicts: [],
    });
    let keys: string | null = "Mod+Shift+K";
    (window.uwork as unknown as Record<string, unknown>).basic = {
      getShortcuts: vi.fn(async () => shortcuts(keys)),
    };
    const { queryClient } = renderShell();
    await waitFor(() =>
      expect(document.querySelector(".uw-newchat")?.textContent).toContain("⌘ ⇧ K"));
    keys = null;
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() =>
      expect(document.querySelector(".uw-newchat-key")).toBeNull());
  });

  it("mac 壳层携带切换钮锚点供折叠态页头避让", () => {
    Object.defineProperty(window.navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh)", configurable: true });
    Object.defineProperty(window, "outerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "outerHeight", { value: 800, configurable: true });
    Object.defineProperty(window.screen, "availWidth", { value: 1440, configurable: true });
    Object.defineProperty(window.screen, "availHeight", { value: 900, configurable: true });
    renderShell();
    const shell = screen.getByLabelText("侧栏").parentElement;
    expect(shell).toHaveAttribute("data-mac", "true");
    expect(shell?.style.getPropertyValue("--uw-toggle-left")).toBe("84px");
  });
});

function withinNav(nav: HTMLElement, label: string): boolean {
  return Array.from(nav.querySelectorAll("a")).some((a) => a.textContent === label);
}

describe("AppShell 侧栏首帧缓存（T13/C2）", () => {
  it("首帧从 localStorage 读取折叠缓存且持久确认前禁用宽度过渡", () => {
    window.localStorage.setItem("uw-sidebar-collapsed", "true");
    renderShell();
    const sidebar = document.querySelector(".uw-sidebar");
    expect(sidebar).not.toBeNull();
    expect(sidebar).toHaveAttribute("data-collapsed", "true");
    expect(sidebar).toHaveAttribute("data-ready", "false");
    window.localStorage.removeItem("uw-sidebar-collapsed");
  });
});

describe("定时任务入口（client-ui §21）", () => {
  it.each(["/", "/chat"])("%s 渲染定时任务路由入口且非当前路由无选中态", async (route) => {
    renderShell(route);
    const entry = await screen.findByRole("link", { name: "定时任务" });
    expect(entry).not.toHaveClass("uw-nav-item-active");
  });

  it.each(["/automations", "/automations/templates", "/automations/runs"])(
    "%s 定时任务入口呈常驻选中态",
    async (route) => {
      renderShell(route);
      const entry = await screen.findByRole("link", { name: "定时任务" });
      expect(entry).toHaveClass("uw-nav-item-active");
    },
  );

  it("新建任务保持动作钮，无常驻选中态", async () => {
    renderShell("/automations");
    const action = await screen.findByRole("button", { name: /新建任务/ });
    expect(action).not.toHaveClass("uw-nav-item-active");
  });

  it("点击进入定时任务页", async () => {
    renderShell();
    await userEvent.click(await screen.findByRole("link", { name: "定时任务" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/automations"));
  });

  it("设置页不渲染定时任务入口", async () => {
    renderShell("/settings/models");
    expect(await screen.findByRole("navigation", { name: "设置导航" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "定时任务" })).toBeNull();
  });
});
