import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTree } from "../SessionTree";

const shellCss = () => readFileSync(path.resolve(__dirname, "../shell.css"), "utf8");
const tokensCss = () => readFileSync(path.resolve(__dirname, "../../theme/tokens.css"), "utf8");

const view = {
  status: 200,
  by_session: [{
    session_id: "s-run", agent_id: "a1", name: "运行中任务",
    updated_at: "2026-11-24T07:05:00Z", status: "running", model: "model-a",
  }, {
    session_id: "s-idle", agent_id: "a1", name: "空闲任务",
    updated_at: "2026-11-24T07:06:00Z", status: "idle", model: "model-a",
  }],
  spaces: [{
    space_id: "sp1", name: "公文整理", icon: "doc", color: "seal", sessions: [{
      session_id: "s-wait", agent_id: "a1", name: "等待工具确认",
      updated_at: "2026-11-24T07:07:00Z", status: "awaiting_confirmation", model: "model-a",
    }],
  }, {
    space_id: "sp-empty", name: "空空间", icon: null, color: null, sessions: [],
  }],
};

/** entry 为路由项：字符串或带草稿 state 的对象（新会话草稿经 router state 携带 spaceId） */
function renderTree(
  entry: string | { pathname: string; state: unknown } = "/",
  viewOverride: typeof view = view,
) {
  vi.stubGlobal("uwork", {
    chat: {
      listSessions: vi.fn().mockResolvedValue(viewOverride),
      interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    },
    workspace: {},
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function NavigateProbe(): React.ReactNode {
    const location = useLocation();
    return <div data-testid="location">{location.pathname}{JSON.stringify(location.state ?? null)}</div>;
  }
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <SessionTree collapsed={false} />
        <NavigateProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { locationProbe: () => screen.getByTestId("location") };
}

const workspaceRow = () => screen.getByRole("button", { name: "工作空间 公文整理" }).closest("li")!;

beforeEach(() => vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
  matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}))));
afterEach(() => vi.unstubAllGlobals());

describe("SidebarLayout 侧栏几何契约（对齐线 20/44、统一内缩）", () => {
  it("侧栏使用 20/44 对齐线且分组标题不换行", () => {
    const css = shellCss();
    const tokens = tokensCss();
    expect(tokens).toContain("--uw-sidebar-icon-line: 20px");
    expect(tokens).toContain("--uw-sidebar-text-line: 44px");
    expect(css).toContain("var(--uw-sidebar-icon-line)");
    expect(css).toContain("var(--uw-sidebar-text-line)");
    expect(css).toMatch(/\.uw-conversation-group-head > button:first-child span\s*\{[^}]*white-space:\s*nowrap/s);
  });

  it("品牌行、分组标题、底部导航与账户行都落在图标线 token 上", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-brand\s*\{[^}]*padding:[^;]*var\(--uw-sidebar-icon-line\)/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title\s*\{[^}]*padding:[^;]*var\(--uw-sidebar-row-inline\)/s);
    expect(css).toMatch(/\.uw-nav-item\s*\{[^}]*padding-inline:\s*var\(--uw-sidebar-row-inline\)/s);
    expect(css).toMatch(/\.uw-account-trigger\s*\{[^}]*padding:[^;]*var\(--uw-sidebar-row-inline\)/s);
  });

  it("图标槽宽由文字线推导；工作空间图标板靠右、取小一级字号，不超过名称字高", () => {
    const css = shellCss();
    const slot = "calc\\(var\\(--uw-sidebar-text-line\\) - var\\(--uw-sidebar-icon-line\\) - var\\(--uw-space-2\\)\\)";
    expect(css).toMatch(new RegExp(`\\.uw-tree \\.ant-conversations-icon\\s*\\{[^}]*width:\\s*${slot}`, "s"));
    // 图标板在槽内靠右：与名称的间距就是条目的图标文字间距（8），不再多出居中留白
    expect(css).toMatch(/\.uw-tree \.ant-conversations-icon\s*\{[^}]*justify-content:\s*flex-end/s);
    expect(css).toMatch(new RegExp(`\\n\\.uw-row-icon-slot\\s*\\{[^}]*width:\\s*${slot}`, "s"));
    expect(css).toMatch(/\.uw-tree \.uw-ws-icon,\s*\.uw-tree \.uw-ws-icon > \.anticon\s*\{[^}]*height:\s*var\(--uw-text-sm\)/s);
    expect(css).toMatch(/\.uw-space-node-name\s*\{[^}]*font-size:\s*var\(--uw-text-base\)/s);
    // 图标板与名称绑定字号 token：小一级 13px < 名称 14px（14px 中文墨迹高约 13px）；token 以 rem 登记，按 16px 换算
    const size = (token: string) => {
      const [, value, unit] = tokensCss().match(new RegExp(`${token}: ([\\d.]+)(px|rem)`))!;
      return Number.parseFloat(value) * (unit === "rem" ? 16 : 1);
    };
    expect(size("--uw-text-sm")).toBe(13);
    expect(size("--uw-text-base")).toBe(14);
  });

  it("分组名 13px、字重 400，权重由颜色承担", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title\s*\{[^}]*font-size:\s*var\(--uw-text-sm\)/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title\s*\{[^}]*font-weight:\s*400/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title\s*\{[^}]*color:\s*var\(--uw-text-quaternary\)/s);
    expect(css).toMatch(/\.uw-settings-nav-group-label\s*\{[^}]*font-size:\s*var\(--uw-text-sm\)/s);
    expect(css).toMatch(/\.uw-settings-nav-group-label\s*\{[^}]*font-weight:\s*400/s);
  });

  it("可选行高亮统一内缩，图标线与文字线不变", () => {
    const tokens = tokensCss();
    expect(tokens).toContain("--uw-sidebar-gutter: 8px");
    expect(tokens).toContain("--uw-sidebar-row-inline: calc(var(--uw-sidebar-icon-line) - var(--uw-sidebar-gutter))");
    const css = shellCss();
    for (const selector of ["\\.uw-newchat", "\\.uw-automations", "\\.uw-tree", "\\.uw-nav", "\\.uw-side-foot", "\\.uw-settings-nav"]) {
      expect(css, selector).toMatch(new RegExp(`${selector}\\s*\\{[^}]*var\\(--uw-sidebar-gutter\\)`, "s"));
    }
    expect(css).not.toMatch(/\.uw-foot-settings\s*\{[^}]*margin-inline-end/s);
  });

  it("底部导航：分割线在导航上方，导航与账户行之间只留白不画线（设置页关于上方有分割线）", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-nav\s*\{[^}]*border-top:\s*1px solid var\(--uw-border-divider\)/s);
    expect(css).toMatch(/\.uw-nav\s*\{[^}]*padding:[^;]*var\(--uw-space-2\) 0 var\(--uw-space-2\)/s);
    expect(css).not.toMatch(/^\.uw-side-foot\s*\{[^}]*border-top/ms);
    expect(css).toMatch(/\.uw-side-foot\s*\{[^}]*padding-block:\s*var\(--uw-space-3\)/s);
    expect(css).toMatch(/\.uw-settings-nav-tail\s*\{[^}]*border-top:\s*1px solid var\(--uw-border-divider\)/s);
  });
});

describe("SidebarLayout 分组折叠（箭头后置、默认隐藏）", () => {
  it("分组标题不设悬停/选中底色", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.ant-conversations-group-title:hover\s*\{[^}]*background:\s*transparent/s);
    expect(css).not.toMatch(/\.uw-group-empty \.uw-conversation-group-head:hover\s*\{/s);
  });

  it("分组toggle在文字后且默认隐藏，hover/focus-within 显示", async () => {
    renderTree();
    const group = await screen.findByRole("button", { name: "最近任务" });
    const toggle = group.querySelector(".uw-group-toggle");
    expect(toggle).not.toBeNull();
    expect(group.lastElementChild).toBe(toggle);
    const css = shellCss();
    expect(css).toMatch(/\.uw-group-toggle\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-conversation-group-head:hover \.uw-group-toggle[^}]*opacity:\s*1/s);
    expect(css).toMatch(/\.uw-conversation-group-head:focus-within \.uw-group-toggle[^}]*opacity:\s*1/s);
  });

  it("分组toggle保留aria-expanded与键盘切换", async () => {
    renderTree();
    const group = await screen.findByRole("button", { name: "最近任务" });
    expect(group).toHaveAttribute("aria-expanded", "true");
    group.focus();
    await userEvent.keyboard("{Enter}");
    expect(group).toHaveAttribute("aria-expanded", "false");
  });

  it("分组顺序：工作空间在上、最近任务在下", async () => {
    renderTree();
    const workspaces = (await screen.findByText("工作空间")).closest(".ant-conversations-group-title")!;
    const recent = screen.getByText("最近任务").closest(".ant-conversations-group-title")!;
    expect(workspaces.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("SidebarLayout 会话行（行尾状态槽、图标位）", () => {
  it("状态槽与「···」同位互斥：所有会话行静止显示状态槽，悬停/聚焦让位；当前行不再常驻菜单钮", async () => {
    renderTree();
    const running = (await screen.findByRole("button", { name: "运行中任务，运行中" })).closest("li")!;
    const idle = screen.getByRole("button", { name: "空闲任务" }).closest("li")!;
    expect(running.querySelector(".uw-row-affordance .uw-session-status-spinner")).not.toBeNull();
    expect(idle.querySelector(".uw-row-affordance")).not.toBeNull();
    expect(idle.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.uw-row-affordance,\s*\.uw-tree \.uw-row-menu\s*\{[^}]*right:\s*var\(--uw-sidebar-row-inline\)/s);
    // 悬停/聚焦让位「···」；选中态不再隐藏状态槽（含当前打开会话）
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item:hover \.uw-row-affordance[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item:focus-within \.uw-row-affordance[^}]*opacity:\s*0/s);
    expect(css).not.toMatch(/\.uw-tree \.ant-conversations-item-active \.uw-row-affordance\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item:hover \.uw-row-menu[^}]*opacity:\s*1/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item:focus-within \.uw-row-menu[^}]*opacity:\s*1/s);
    // 工作空间行（当前草稿空间）仍常显菜单与新建任务钮；会话行选中不再常显菜单
    expect(css).toMatch(/\.uw-tree \.uw-workspace-row\.ant-conversations-item-active \.uw-row-menu\s*\{[^}]*opacity:\s*1/s);
    expect(css).not.toMatch(/\.uw-tree \.ant-conversations-item-active \.uw-row-menu\s*\{/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item-active \.uw-space-new\s*\{[^}]*opacity:\s*1/s);
  });

  it("状态槽按优先级渲染转圈/橙点/绿点/红点，已查看不显示；图形 aria-hidden、可访问名暴露状态", async () => {
    const statusView = {
      status: 200,
      by_session: [
        {
          session_id: "s-run", agent_id: "a1", name: "运行任务",
          updated_at: "2026-11-24T07:05:00Z", status: "running", model: "model-a",
        },
        {
          session_id: "s-done", agent_id: "a1", name: "完成任务",
          updated_at: "2026-11-24T07:05:00Z", status: "idle", model: "model-a",
          unread: true, last_terminal_state: "completed",
        },
        {
          session_id: "s-fail", agent_id: "a1", name: "失败任务",
          updated_at: "2026-11-24T07:05:00Z", status: "failed", model: "model-a",
          unread: true, last_terminal_state: "failed",
        },
        {
          session_id: "s-read", agent_id: "a1", name: "已读任务",
          updated_at: "2026-11-24T07:05:00Z", status: "idle", model: "model-a",
          unread: false, last_terminal_state: "completed",
        },
      ],
      spaces: [{
        space_id: "sp1", name: "公文整理", icon: "doc", color: "seal", sessions: [{
          session_id: "s-wait", agent_id: "a1", name: "等待工具确认",
          updated_at: "2026-11-24T07:07:00Z", status: "awaiting_confirmation", model: "model-a",
          unread: false,
        }],
      }],
    };
    renderTree("/", statusView);
    const run = (await screen.findByRole("button", { name: "运行任务，运行中" })).closest("li")!;
    expect(run.querySelector(".uw-row-affordance .uw-session-status-spinner")?.getAttribute("aria-hidden")).toBe("true");
    const wait = screen.getByRole("button", { name: "等待工具确认，等待确认" }).closest("li")!;
    expect(wait.querySelector(".uw-row-affordance .uw-session-status-waiting")?.getAttribute("aria-hidden")).toBe("true");
    const done = screen.getByRole("button", { name: "完成任务，有新结果：已完成" }).closest("li")!;
    expect(done.querySelector(".uw-row-affordance .uw-session-status-completed")).not.toBeNull();
    const fail = screen.getByRole("button", { name: "失败任务，有新结果：失败或中断" }).closest("li")!;
    expect(fail.querySelector(".uw-row-affordance .uw-session-status-failed")).not.toBeNull();
    const read = screen.getByRole("button", { name: "已读任务" }).closest("li")!;
    expect(read.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
    expect(document.querySelector(".uw-session-unread")).toBeNull();
    const css = shellCss();
    expect(css).not.toMatch(/\.uw-session-unread\s*\{/);
    expect(css).toMatch(/\.uw-session-status-completed\s*\{[^}]*background:\s*var\(--uw-status-success-icon\)/s);
    expect(css).toMatch(/\.uw-session-status-spinner\s*\{[^}]*color:\s*var\(--uw-status-info-icon\)/s);
    expect(css).toMatch(/\.uw-session-status-spinner\s*\{[^}]*font-size:\s*var\(--uw-text-xs\)/s);
    expect(css).not.toMatch(/font-size:\s*[0-9]+px/);
  });

  it("「最近任务」会话不留图标位与分组名同线；工作空间子会话留图标位与工作空间名同线", async () => {
    renderTree();
    const recent = (await screen.findByRole("button", { name: "运行中任务，运行中" })).closest("li")!;
    const child = screen.getByText("等待工具确认").closest("li")!;
    expect(recent.querySelector(".ant-conversations-icon")).toBeNull();
    expect(child.querySelector(".ant-conversations-icon .uw-row-icon-slot")).not.toBeNull();
  });
});

describe("SidebarLayout 工作空间行（整行切换、新建任务钮、无计数无箭头）", () => {
  it("行内无任务计数与折叠箭头；点击整行切换展开，不触发进入草稿", async () => {
    const { locationProbe } = renderTree();
    const row = (await screen.findByRole("button", { name: "工作空间 公文整理" })).closest("li")!;
    expect(row.querySelector(".uw-space-node-count")).toBeNull();
    expect(row.querySelector(".uw-group-toggle")).toBeNull();
    const toggle = screen.getByRole("button", { name: "工作空间 公文整理" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // 工作空间子会话保留图标位：标题与工作空间名同线
    expect(screen.getByText("等待工具确认").closest("li")!.querySelector(".ant-conversations-icon .uw-row-icon-slot")).not.toBeNull();
    await userEvent.click(toggle);
    expect(screen.queryByText("等待工具确认")).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(locationProbe().textContent).toBe("/null"); // 未进入草稿
    // 整行点击只切换展开，不得把该行残留为选中态
    expect(row).not.toHaveClass("ant-conversations-item-active");
    await userEvent.click(toggle);
    expect(screen.getByText("等待工具确认")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("无会话的工作空间行不带 aria-expanded", async () => {
    renderTree();
    expect(await screen.findByRole("button", { name: "工作空间 空空间" })).not.toHaveAttribute("aria-expanded");
  });

  it("新建任务钮进入该空间草稿，且不触发行切换", async () => {
    const { locationProbe } = renderTree();
    const create = await screen.findByRole("button", { name: "在工作空间 公文整理 新建任务" });
    expect(create).toHaveClass("uw-space-new");
    await userEvent.click(create);
    await waitFor(() => expect(locationProbe().textContent).toBe('/chat{"newDraft":true,"spaceId":"sp1"}'));
    expect(screen.getByText("等待工具确认")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "工作空间 公文整理" })).toHaveAttribute("aria-expanded", "true");
  });

  it("草稿所在的工作空间行呈选中态", async () => {
    renderTree({ pathname: "/chat", state: { status: 200, spaceId: "sp1" } });
    expect(await screen.findByRole("button", { name: "工作空间 公文整理" })).toBeInTheDocument();
    expect(workspaceRow()).toHaveClass("ant-conversations-item-active");
    expect(screen.getByRole("button", { name: "工作空间 空空间" }).closest("li")).not.toHaveClass("ant-conversations-item-active");
  });

  it("分组「+」与行尾钮默认隐藏，hover/focus-within/选中显示；工作空间行的「···」让出最右槽位", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.uw-conversation-group-add\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-conversation-group-head:focus-within \.uw-conversation-group-add[^}]*opacity:\s*1/s);
    expect(css).toMatch(/\.uw-tree \.uw-space-new\s*\{[^}]*right:\s*var\(--uw-sidebar-row-inline\)/s);
    expect(css).toMatch(/\.uw-tree \.uw-space-new\s*\{[^}]*opacity:\s*0/s);
    for (const state of ["hover", "focus-within"]) {
      expect(css).toMatch(new RegExp(`\\.uw-tree \\.ant-conversations-item:${state} \\.uw-space-new[^}]*opacity:\\s*1`, "s"));
    }
    expect(css).toMatch(/\.uw-tree \.ant-conversations-item-active \.uw-space-new\s*\{[^}]*opacity:\s*1/s);
    expect(css).toMatch(/\.uw-tree \.uw-workspace-row \.uw-row-menu\s*\{[^}]*right:\s*calc\(var\(--uw-sidebar-row-inline\) \+ var\(--uw-space-6\) \+ var\(--uw-space-1\)\)/s);
    expect(css).not.toMatch(/uw-space-node-toggle|uw-space-node-count/);
  });

  it("底部导航行高 32、字号 14；分组与工作空间名不加粗", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-nav-item\s*\{[^}]*min-height:\s*32px/s);
    expect(css).toMatch(/\.uw-nav-item\s*\{[^}]*font-size:\s*var\(--uw-text-base\)/s);
    expect(css).not.toMatch(/\.uw-space-node-label\s*\{[^}]*font-weight/s);
  });
});

describe("SidebarLayout 长列表默认收起（更多/收起）", () => {
  const buildView = (recentCount: number, spaceSessionCount: number) => ({
    status: 200,
    by_session: Array.from({ length: recentCount }, (_, index) => ({
      session_id: `s-${index}`, agent_id: "a1", name: `最近任务${index}`,
      updated_at: "2026-11-24T07:05:00Z", status: "idle", model: "model-a",
    })),
    spaces: [{
      space_id: "sp1", name: "公文整理", icon: "doc", color: "seal",
      sessions: Array.from({ length: spaceSessionCount }, (_, index) => ({
        session_id: `w-${index}`, agent_id: "a1", name: `空间任务${index}`,
        updated_at: "2026-11-24T07:05:00Z", status: "idle", model: "model-a",
      })),
    }],
  });

  it("默认只露出前 5 条，最近任务与工作空间内任务同口径，超出的收起", async () => {
    renderTree("/", buildView(8, 8));
    expect(await screen.findByText("最近任务4")).toBeInTheDocument();
    expect(screen.queryByText("最近任务5")).toBeNull();
    expect(screen.getByText("空间任务4")).toBeInTheDocument();
    expect(screen.queryByText("空间任务5")).toBeNull();
    expect(screen.getByRole("button", { name: "展开更多最近任务" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开更多公文整理的任务" })).toBeInTheDocument();
  });

  it("「更多」每次多展开 5 条，「收起」回到默认行数", async () => {
    renderTree("/", buildView(12, 12));
    await userEvent.click(await screen.findByRole("button", { name: "展开更多最近任务" }));
    expect(await screen.findByText("最近任务9")).toBeInTheDocument();
    expect(screen.queryByText("最近任务10")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "展开更多最近任务" }));
    expect(await screen.findByText("最近任务11")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开更多最近任务" })).toBeNull();
    expect(screen.getByRole("button", { name: "收起最近任务" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "收起最近任务" }));
    expect(await screen.findByText("最近任务4")).toBeInTheDocument();
    expect(screen.queryByText("最近任务5")).toBeNull();
  });

  it("工作空间内任务的「更多/收起」独立于最近任务", async () => {
    renderTree("/", buildView(3, 8));
    await userEvent.click(await screen.findByRole("button", { name: "展开更多公文整理的任务" }));
    expect(await screen.findByText("空间任务7")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "收起公文整理的任务" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开更多最近任务" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "收起公文整理的任务" }));
    expect(await screen.findByText("空间任务4")).toBeInTheDocument();
    expect(screen.queryByText("空间任务5")).toBeNull();
  });

  it("任务行行高 28、列表行间距 2，收起入口是文字按钮且无悬停行底色、不带行尾菜单", async () => {
    renderTree("/", buildView(8, 1));
    const row = (await screen.findByText("最近任务0")).closest("li")!;
    expect(row).toHaveStyle({ height: "28px" });
    const moreRow = (await screen.findByRole("button", { name: "展开更多最近任务" })).closest("li")!;
    expect(moreRow.querySelector(".uw-row-menu")).toBeNull();
    const css = shellCss();
    expect(css).toMatch(/\.uw-tree \.ant-conversations \.ant-conversations-item\s*\{[^}]*min-height:\s*28px/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations \.ant-conversations-list\s*\{[^}]*gap:\s*2px/s);
    expect(css).toMatch(/\.uw-tree \.ant-conversations \.ant-conversations-item\.uw-tree-more-row,\s*\.uw-tree \.ant-conversations \.ant-conversations-item\.uw-tree-more-row:hover\s*\{[^}]*background:\s*transparent/s);
  });
});

describe("SidebarLayout 定时任务入口（client-ui §2）", () => {
  it("与新建任务同款普通行：行高 32、字号 14、同对齐线与内缩，无常驻选中态", () => {
    const css = shellCss();
    expect(css).toMatch(/\.uw-newchat,\s*\.uw-automations\s*\{[^}]*height:\s*32px/s);
    expect(css).toMatch(/\.uw-newchat,\s*\.uw-automations\s*\{[^}]*font-size:\s*var\(--uw-text-base\)/s);
    expect(css).toMatch(/\.uw-newchat,\s*\.uw-automations\s*\{[^}]*padding:\s*0 var\(--uw-sidebar-row-inline\)/s);
    expect(css).toMatch(/\.uw-automations\s*\{[^}]*margin:\s*0 var\(--uw-sidebar-gutter\)/s);
    // 动作钮不随当前路由呈选中：CSS 中不存在定时任务的选中态类
    expect(css).not.toMatch(/uw-automations-current/);
  });
});

