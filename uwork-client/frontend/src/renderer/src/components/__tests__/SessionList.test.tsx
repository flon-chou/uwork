import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTree } from "../SessionTree";

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
}

const sessions = {
  status: 200,
  by_session: [
    { session_id: "s1", agent_id: "a1", name: "按会话一", updated_at: "2026-11-24T07:05:00Z", status: "idle", model: "model-a" },
    { session_id: "s2", agent_id: "a1", name: "等待确认", updated_at: "2026-11-24T07:06:00Z", status: "awaiting_confirmation", model: "model-b" },
  ],
  spaces: [{
    space_id: "sp1", name: "公文整理", icon: "doc", color: "seal", sessions: [
      { session_id: "s3", agent_id: "a1", name: "空间会话", updated_at: "2026-11-24T07:07:00Z", status: "running", model: "model-c" },
    ],
  }],
};

function renderList(route = "/chat", view: typeof sessions | { status: number; by_session: typeof sessions.by_session; spaces: typeof sessions.spaces } = sessions) {
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const update = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const archive = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const archiveSession = vi.fn().mockResolvedValue({ status: 204, body: {} });
  const renameSession = vi.fn().mockResolvedValue({ status: 200, body: { title: "按会话一改", title_source: "manual" } });
  const folders = vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } });
  vi.stubGlobal("uwork", {
    chat: {
      listSessions: vi.fn().mockResolvedValue(view),
      interrupt,
      renameSession,
    },
    workspace: {
      update, archive, archiveSession, folders,
      convertDefault: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      pickFolder: vi.fn().mockResolvedValue({ canceled: true, path: null }),
      create: vi.fn().mockResolvedValue({ status: 200, body: { id: "sp-new" } }),
      bindFolder: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      setPrimary: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      unbind: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      listKbs: vi.fn().mockResolvedValue({ status: 200, body: { kbs: [] } }),
      bindKb: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      unbindKb: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    },
    kb: {
      list: vi.fn().mockResolvedValue({ status: 200, body: { kbs: [] } }),
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/chat" element={<SessionTree collapsed={false} />} />
            <Route path="/chat/:sessionId/:agentId" element={<SessionTree collapsed={false} />} />
          </Routes>
          <LocationProbe />
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
  return { interrupt, update, archive, archiveSession, renameSession };
}

beforeEach(() => vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
  matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}))));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SessionList（Conversations）", () => {
  it("渲染两组与状态点；最近任务行不留图标位，工作空间子会话预留图标位，不展示时间", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T07:30:00Z"));
    renderList();
    expect(await screen.findByText("最近任务")).toBeInTheDocument();
    expect(await screen.findByText("工作空间")).toBeInTheDocument();
    const spaceLabel = await screen.findByText("公文整理");
    expect(screen.queryByText("运行中")).toBeNull();
    expect(screen.queryByText("25分钟前")).toBeNull();
    expect(screen.getByText("空间会话").closest("li")?.querySelector(".uw-session-status-spinner")).not.toBeNull();
    expect(screen.getByText("按会话一").closest("li")?.querySelector(".uw-session-status")).toBeNull();
    // 「最近任务」会话标题与分组名同线：不渲染图标位；工作空间子会话与工作空间名同线：预留图标位
    const sessionRow = screen.getByText("按会话一").closest("li");
    const childRow = screen.getByText("空间会话").closest("li");
    const spaceRow = spaceLabel.closest("li");
    expect(sessionRow?.querySelector(".ant-conversations-icon")).toBeNull();
    expect(childRow?.querySelector(".ant-conversations-icon .uw-row-icon-slot")).not.toBeNull();
    expect(spaceRow?.querySelector(".ant-conversations-icon")).not.toBeNull();
    expect(screen.queryByText("model-a")).toBeNull();
  });

  it("悬停会话标题显示详情浮窗", async () => {
    renderList();
    await userEvent.hover(await screen.findByText("按会话一"));
    expect(await screen.findByText("空闲")).toBeInTheDocument();
    // 模型不展示（2026-12 用户裁定：会话模型会变）；绝对时间挂 <time> title
    expect(screen.queryByText("model-a")).toBeNull();
    expect(screen.getByTitle(/2026-11-24/)).toBeInTheDocument();
  });

  it("侧栏用稳定 group ID，展示名单独映射", async () => {
    renderList();
    expect(await screen.findByText("最近任务")).toBeInTheDocument();
    expect(screen.getByText("工作空间")).toBeInTheDocument();
    expect(screen.queryByText("按会话", { selector: ".uw-conversation-group-head button span" })).toBeNull();
    expect(screen.queryByText("自定义空间", { selector: ".uw-conversation-group-head button span" })).toBeNull();
  });

  it("没有工作空间时「工作空间」分组常驻为空态卡片，保留新建入口与最近任务会话菜单", async () => {
    renderList("/chat", { status: 200, by_session: sessions.by_session, spaces: [] });
    await screen.findByText("按会话一");
    const group = screen.getByRole("button", { name: "工作空间" });
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(document.querySelectorAll(".uw-workspace-row")).toHaveLength(0);
    expect(document.querySelector(".uw-group-anchor")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("暂无工作空间")).toBeInTheDocument();
    expect(screen.queryByText("暂无任务")).toBeNull();
    expect(screen.getByRole("button", { name: "新建工作空间" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会话操作 按会话一" })).toBeInTheDocument();
    await userEvent.click(group);
    expect(group).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("暂无工作空间")).toBeNull();
    await userEvent.click(group);
    expect(group).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("暂无工作空间")).toBeInTheDocument();
  });

  it("无任何会话与工作空间时两组各显示空态卡片", async () => {
    renderList("/chat", { status: 200, by_session: [], spaces: [] });
    expect(await screen.findByRole("button", { name: "工作空间" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最近任务" })).toBeInTheDocument();
    expect(screen.getByText("暂无工作空间")).toBeInTheDocument();
    expect(screen.getByText("暂无任务")).toBeInTheDocument();
    expect(document.querySelectorAll(".uw-group-empty")).toHaveLength(2);
    expect(screen.queryByText("暂无会话，点「新建任务」开始")).toBeNull();
    const recent = screen.getByRole("button", { name: "最近任务" });
    await userEvent.click(recent);
    expect(recent).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("暂无任务")).toBeNull();
  });

  it("只有最近任务无数据时仅最近任务分组显示空态卡片", async () => {
    renderList("/chat", { status: 200, by_session: [], spaces: sessions.spaces });
    expect(await screen.findByText("公文整理")).toBeInTheDocument();
    expect(screen.getByText("暂无任务")).toBeInTheDocument();
    expect(screen.queryByText("暂无工作空间")).toBeNull();
    expect(document.querySelectorAll(".uw-group-empty")).toHaveLength(1);
  });

  it("行尾「···」是图标钮且仅随悬停浮出", async () => {
    renderList();
    const trigger = await screen.findByRole("button", { name: "会话操作 按会话一" });
    expect(trigger).toHaveClass("uw-row-menu");
    expect(trigger.textContent).toBe("");
  });

  it("两组均可收起，分组标题是带 aria-expanded 的按钮", async () => {
    renderList();
    const by = await screen.findByRole("button", { name: "最近任务" });
    const custom = screen.getByRole("button", { name: "工作空间" });
    expect(by).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(by);
    expect(by).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(custom);
    expect(custom).toHaveAttribute("aria-expanded", "false");
  });

  it("会话项经原生激活按钮可达，Enter 激活且不重绘行", async () => {
    renderList();
    const label = await screen.findByText("按会话一");
    const row = label.closest("li");
    expect(row).not.toBeNull();
    expect(row).not.toHaveAttribute("tabindex");
    const activate = row!.querySelector<HTMLElement>(".uw-session-activate")!;
    activate.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s1/a1"));
    expect(label.closest("li")).toBe(row);
  });

  it("等待确认会话不在任务列表显示授权/停止入口（二轮反馈）", async () => {
    const { interrupt } = renderList("/chat/s2/a1");
    // 会话本体列表照常渲染
    expect(await screen.findByText(/等待确认/)).toBeInTheDocument();
    expect(screen.queryByText("等待工具确认")).toBeNull();
    expect(screen.queryByRole("button", { name: "打断当前轮" })).toBeNull();
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("工作空间行的新建任务钮进入该空间草稿", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "在工作空间 公文整理 新建任务" }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
  });

  it("工作空间行菜单含图标与颜色、文件夹、归档（危险项），不含在设置中管理", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    expect(screen.getByRole("menuitem", { name: "重命名" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "图标与颜色" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "文件夹" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "归档" })).toHaveClass("ant-dropdown-menu-item-danger");
    expect(screen.getByRole("menuitem", { name: "重命名" })).not.toHaveClass("ant-dropdown-menu-item-danger");
    expect(screen.queryByRole("menuitem", { name: "在设置中管理" })).toBeNull();
  });

  it("图标与颜色弹窗保存名称、图标与颜色", async () => {
    const { update } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    await userEvent.click(await screen.findByText("图标与颜色"));
    const dialog = await screen.findByRole("dialog", { name: "图标与颜色" });
    const name = within(dialog).getByLabelText("空间名称");
    await userEvent.clear(name);
    await userEvent.type(name, "公文整理二");
    await userEvent.click(within(dialog).getByRole("radio", { name: "图标：表格" }));
    await userEvent.click(within(dialog).getByRole("radio", { name: "颜色：蓝色" }));
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("sp1", {
      name: "公文整理二", icon: "table", color: "blue",
    }));
  });

  it("空间菜单文件夹入口打开 Modal 绑定弹窗", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    expect(await screen.findByRole("menuitem", { name: "文件夹" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitem", { name: "文件夹" }));
    const dialog = await screen.findByRole("dialog", { name: "文件夹 · 公文整理" });
    expect(dialog.closest(".ant-modal")).not.toBeNull();
    expect(dialog.closest(".ant-drawer")).toBeNull();
    expect(await within(dialog).findByText(/暂无绑定文件夹/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /关\s*闭/ })).toBeInTheDocument();
  });

  it("空间归档需二次确认并调用归档接口", async () => {
    const { archive } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    await userEvent.click(await screen.findByText("归档"));
    expect(archive).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "归档工作空间" });
    const confirm = within(dialog).getByRole("button", { name: /归\s*档/ });
    expect(confirm).toHaveClass("ant-btn-dangerous");
    await userEvent.click(confirm);
    await waitFor(() => expect(archive).toHaveBeenCalledWith("sp1"));
  });

  it("工作空间分组标题的新建按钮打开弹窗", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "新建工作空间" }));
    expect(await screen.findByRole("dialog", { name: "新建工作空间" })).toBeInTheDocument();
  });

  it("会话行重命名仍走原接口", async () => {
    const { update } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    await userEvent.click(await screen.findByText("重命名"));
    const input = screen.getByLabelText("空间重命名输入");
    await userEvent.clear(input);
    await userEvent.type(input, "公文整理二");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(update).toHaveBeenCalledWith("sp1", { name: "公文整理二" }));
  });

  it("会话菜单含重命名、挂接知识库、归档与删除（后两者危险项），不再提供迁移到工作空间", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "会话操作 按会话一" }));
    expect(screen.getByRole("menuitem", { name: "重命名" }))
      .not.toHaveClass("ant-dropdown-menu-item-danger");
    expect(screen.getByRole("menuitem", { name: "挂接知识库" }))
      .not.toHaveClass("ant-dropdown-menu-item-danger");
    const archive = await screen.findByRole("menuitem", { name: "归档" });
    expect(archive).toHaveClass("ant-dropdown-menu-item-danger");
    expect(screen.getByRole("menuitem", { name: "删除" })).toHaveClass("ant-dropdown-menu-item-danger");
    expect(screen.getAllByRole("menuitem")).toHaveLength(4);
    expect(screen.queryByText(/迁移到/)).toBeNull();
  });

  it("空间菜单知识库入口打开 Modal 绑定弹窗（US-CLI-206）", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    expect(await screen.findByRole("menuitem", { name: "知识库" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitem", { name: "知识库" }));
    const dialog = await screen.findByRole("dialog", { name: "知识库 · 公文整理" });
    expect(dialog.closest(".ant-modal")).not.toBeNull();
    expect(dialog.closest(".ant-drawer")).toBeNull();
    expect(await within(dialog).findByText(/暂无绑定知识库/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /关\s*闭/ })).toBeInTheDocument();
  });

  it("会话行重命名走内核改名端点", async () => {
    const { renameSession } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "会话操作 按会话一" }));
    await userEvent.click(await screen.findByText("重命名"));
    const dialog = await screen.findByRole("dialog", { name: "重命名会话" });
    const input = within(dialog).getByLabelText("会话名称");
    await userEvent.clear(input);
    await userEvent.type(input, "按会话一改");
    await userEvent.click(within(dialog).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(renameSession).toHaveBeenCalledWith({
      sessionId: "s1", name: "按会话一改",
    }));
  });

  it("会话归档需二次确认（危险确认钮、默认焦点取消）并向归档接口提交", async () => {
    const { archiveSession } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "会话操作 按会话一" }));
    await userEvent.click(await screen.findByText("归档"));
    expect(archiveSession).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "归档任务" });
    expect(within(dialog).getByText(/不删除对话记录/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole("button", { name: /归\s*档/ });
    expect(confirm).toHaveClass("ant-btn-dangerous");
    const cancel = within(dialog).getByRole("button", { name: /取\s*消/ });
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    expect(archiveSession).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "会话操作 按会话一" }));
    await userEvent.click(await screen.findByText("归档"));
    const secondDialog = await screen.findByRole("dialog", { name: "归档任务" });
    await userEvent.click(within(secondDialog).getByRole("button", { name: /归\s*档/ }));
    await waitFor(() => expect(archiveSession).toHaveBeenCalledWith("s1"));
  });
});

describe("SessionTree 行语义（T12A/A4）", () => {
  it("会话/空间行容器不再携带 role=button，激活走原生按钮", async () => {
    renderList();
    await screen.findByText("按会话一");
    expect(document.querySelectorAll("li[role='button']").length).toBe(0);
    expect(document.querySelectorAll(".uw-session-activate").length).toBeGreaterThan(0);
  });
});
