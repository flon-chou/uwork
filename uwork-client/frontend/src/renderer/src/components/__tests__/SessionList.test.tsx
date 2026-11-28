import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  const migrate = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const prepareDraft = vi.fn().mockResolvedValue({ status: 200 });
  const update = vi.fn().mockResolvedValue({ status: 200, body: {} });
  vi.stubGlobal("uwork", {
    chat: {
      listSessions: vi.fn().mockResolvedValue(view),
      interrupt,
      prepareDraft,
    },
    workspace: { migrate, update },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="/chat" element={<SessionTree collapsed={false} />} />
          <Route path="/chat/:sessionId/:agentId" element={<SessionTree collapsed={false} />} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { migrate, interrupt, prepareDraft, update };
}

beforeEach(() => vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
  matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}))));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SessionList（Conversations）", () => {
  it("渲染两组与状态点，会话行预留图标位且不展示时间", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T07:30:00Z"));
    renderList();
    expect(await screen.findByText("按会话")).toBeInTheDocument();
    expect(await screen.findByText("自定义空间")).toBeInTheDocument();
    const spaceLabel = await screen.findByText("公文整理");
    expect(screen.queryByText("运行中")).toBeNull();
    expect(screen.queryByText("25分钟前")).toBeNull();
    expect(screen.getByText("空间会话").closest("li")?.querySelector(".uw-session-status-running")).not.toBeNull();
    expect(screen.getByText("按会话一").closest("li")?.querySelector(".uw-session-status")).toBeNull();
    const sessionRow = screen.getByText("按会话一").closest("li");
    const spaceRow = spaceLabel.closest("li");
    expect(sessionRow?.querySelector(".uw-row-icon-slot")).not.toBeNull();
    expect(sessionRow?.querySelector(".ant-conversations-icon")).not.toBeNull();
    expect(spaceRow?.querySelector(".ant-conversations-icon")).not.toBeNull();
    expect(screen.queryByText("model-a")).toBeNull();
  });

  it("悬停会话标题显示详情浮窗", async () => {
    renderList();
    await userEvent.hover(await screen.findByText("按会话一"));
    expect(await screen.findByText("model-a")).toBeInTheDocument();
    expect(screen.getByText(/2026-11-24/)).toBeInTheDocument();
  });

  it("没有自定义空间时不显示会话菜单与空分组", async () => {
    renderList("/chat", { status: 200, by_session: sessions.by_session, spaces: [] });
    await screen.findByText("按会话一");
    expect(screen.queryByRole("button", { name: "迁移会话 按会话一" })).toBeNull();
    expect(screen.queryByRole("button", { name: "自定义空间" })).toBeNull();
  });

  it("迁移触发钮是图标钮且仅随悬停浮出", async () => {
    renderList();
    const trigger = await screen.findByRole("button", { name: "迁移会话 按会话一" });
    expect(trigger).toHaveClass("uw-row-menu");
    expect(trigger.textContent).toBe("");
  });

  it("两组均可收起，分组标题是带 aria-expanded 的按钮", async () => {
    renderList();
    const by = await screen.findByRole("button", { name: "按会话" });
    const custom = screen.getByRole("button", { name: "自定义空间" });
    expect(by).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(by);
    expect(by).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(custom);
    expect(custom).toHaveAttribute("aria-expanded", "false");
  });

  it("Tab 可达会话项，Enter 激活且不重绘行", async () => {
    renderList();
    const label = await screen.findByText("按会话一");
    const row = label.closest("li");
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(row as Element, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s1/a1"));
    expect(label.closest("li")).toBe(row);
  });

  it("等待确认会话显示暂停态与停止入口，不提供确认按钮", async () => {
    const { interrupt } = renderList("/chat/s2/a1");
    expect(await screen.findByText("等待工具确认")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
    expect(interrupt).toHaveBeenCalledWith("s2", "a1");
    expect(screen.queryByRole("button", { name: "允许" })).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  });

  it("空间行点击只准备该空间草稿", async () => {
    const { prepareDraft } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "进入工作空间 公文整理" }));
    expect(prepareDraft).toHaveBeenCalledWith({ spaceId: "sp1" });
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
  });

  it("空间行菜单支持重命名与设置中心管理", async () => {
    const { update } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 公文整理" }));
    await userEvent.click(await screen.findByText("重命名"));
    const input = screen.getByLabelText("空间重命名输入");
    await userEvent.clear(input);
    await userEvent.type(input, "公文整理二");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(update).toHaveBeenCalledWith("sp1", { name: "公文整理二" }));
    await userEvent.click(screen.getByRole("button", { name: "空间操作 公文整理" }));
    await userEvent.click(await screen.findByText("在设置中管理"));
    expect(screen.getByTestId("location")).toHaveTextContent("/settings/workspaces?space=sp1");
  });

  it("会话菜单可选择目标空间完成迁移", async () => {
    const { migrate } = renderList();
    await userEvent.click(await screen.findByRole("button", { name: "迁移会话 按会话一" }));
    await userEvent.click(await screen.findByText("迁移到 公文整理"));
    await waitFor(() => expect(migrate).toHaveBeenCalledWith("s1", "sp1"));
  });

  it("非空闲会话的迁移菜单禁用并说明原因", async () => {
    renderList();
    await userEvent.click(await screen.findByRole("button", { name: "迁移会话 空间会话" }));
    const item = await screen.findByText("迁移到 公文整理");
    expect(item.closest("[aria-disabled='true']")).not.toBeNull();
    expect(item.closest("[aria-disabled='true']")).toHaveAttribute("title", "会话运行中，不能迁移");
  });
});
