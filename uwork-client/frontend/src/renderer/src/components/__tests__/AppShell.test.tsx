// 应用外壳（3.1/3.2 修复回归）：侧栏两组会话/空间列表（US-CLI-16）＋设置入口
// 在底部个人信息行（2026-11-23 用户裁定）＋「工作空间」不再作导航项。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../AppShell";
import { authStore } from "../../authStore";
import type { AuthCallResult } from "../../api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> => Promise.resolve({ status: 200, body });

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}{location.search}</div>;
}

function renderShell(route = "/chat") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Routes>
          <Route path="*" element={<AppShell><p>页面</p></AppShell>} />
        </Routes>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const prepareDraft = vi.fn(() => Promise.resolve({ status: 200 }));
const listSessions = vi.fn(() =>
  Promise.resolve({
    status: 200,
    by_session: [{ session_id: "sess-a", agent_id: "agent-1", name: "通知口径整理" }],
    spaces: [
      {
        space_id: "sp-work",
        name: "公文整理",
        sessions: [{ session_id: "sess-b", agent_id: "agent-1", name: "纪要提取" }],
      },
    ],
  }),
);

beforeEach(() => {
  prepareDraft.mockClear();
  listSessions.mockClear();
  listSessions.mockImplementation(() =>
    Promise.resolve({
      status: 200,
      by_session: [{ session_id: "sess-a", agent_id: "agent-1", name: "通知口径整理" }],
      spaces: [
        {
          space_id: "sp-work",
          name: "公文整理",
          sessions: [{ session_id: "sess-b", agent_id: "agent-1", name: "纪要提取" }],
        },
      ],
    }),
  );
  authStore.set({ accountId: "acct-1", email: "user@example.com" });
  vi.stubGlobal("uwork", {
    org: { me: () => ok({}) },
    migration: { hint: () => Promise.resolve({ legacy_detected: false, hint_dismissed: false }) },
    chat: { prepareDraft, listSessions },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("进入会话口径（复核修复）", () => {
  it("「新会话」只准备草稿并进入 /chat，不预建会话", async () => {
    renderShell();
    await userEvent.click(screen.getByRole("button", { name: /新会话/ }));
    expect(prepareDraft).toHaveBeenCalledWith(undefined);
    await waitFor(() =>
      expect(screen.getByTestId("location")).toHaveTextContent("/chat"),
      { timeout: 5000 },
    );
  });

  it("⌘N 只准备草稿并进入 /chat，不预建会话", async () => {
    renderShell("/workspace");
    await userEvent.keyboard("{Meta>}n{/Meta}");
    expect(prepareDraft).toHaveBeenCalledWith(undefined);
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
  });

  it("内核不可达时列表显示不可用与重试，不伪装成空态", async () => {
    listSessions.mockImplementationOnce(() =>
      Promise.resolve({ status: 503, by_session: [], spaces: [], detail: "内核未启动或不可达" }),
    );
    renderShell();
    const tree = await screen.findByLabelText("会话与空间列表");
    expect(await within(tree).findByText(/会话列表暂不可用/)).toBeInTheDocument();
    expect(tree).not.toHaveTextContent("暂无会话");
    await userEvent.click(within(tree).getByRole("button", { name: "重试" }));
    expect(await within(tree).findByTitle("通知口径整理")).toBeInTheDocument();
  });
});

describe("侧栏两组列表（US-CLI-16）", () => {
  it("展开态渲染「按会话」与「自定义空间」两组及会话行；点会话行进入对应会话路由", async () => {
    renderShell();
    const tree = await screen.findByLabelText("会话与空间列表");
    // 列表先经「加载中」再落两组（异步查询），组头需等待
    expect(await within(tree).findByText("按会话")).toBeInTheDocument();
    expect(within(tree).getByText("自定义空间")).toBeInTheDocument();
    // 会话行与空间行经异步查询落位（findBy 等待）
    await screen.findByTitle("通知口径整理");
    await screen.findByText("公文整理");

    await userEvent.click(screen.getByTitle("通知口径整理"));
    expect(screen.getByTestId("location")).toHaveTextContent("/chat/sess-a/agent-1");
  });

  it("空间行展开见其会话；「管理空间」入口跳 /workspace?space=", async () => {
    renderShell();
    await screen.findByText("公文整理");
    await userEvent.click(screen.getByTitle("公文整理"));
    expect(screen.getByTitle("纪要提取")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "管理空间 公文整理" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/workspace?space=sp-work");
  });

  it("两组头部均可收起（aria-expanded 翻转）", async () => {
    renderShell();
    const byHead = await screen.findByRole("button", { name: /按会话/ });
    expect(byHead).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(byHead);
    expect(byHead).toHaveAttribute("aria-expanded", "false");
    const spacesHead = screen.getByRole("button", { name: /自定义空间/ });
    await userEvent.click(spacesHead);
    expect(spacesHead).toHaveAttribute("aria-expanded", "false");
  });

  it("折叠侧栏后会话树不渲染，设置入口仍可达", async () => {
    renderShell();
    await screen.findByLabelText("会话与空间列表");
    await userEvent.click(screen.getByRole("button", { name: "折叠侧栏" }));
    expect(screen.queryByLabelText("会话与空间列表")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "设置" })).toBeInTheDocument();
  });
});

describe("设置与工作空间入口位置（2026-11-23 裁定）", () => {
  it("设置入口在底部个人信息行；「账号」导航组不再含设置项", async () => {
    renderShell();
    const settings = await screen.findByRole("link", { name: "设置" });
    expect(settings.closest(".uw-side-foot")).not.toBeNull();
    const nav = screen.getByLabelText("主导航");
    expect(nav).not.toContainElement(settings);
    expect(withinNav(nav, "设置")).toBe(false);
    expect(withinNav(nav, "计费与套餐")).toBe(true);
  });

  it("「工作台」导航组不再含「工作空间」独立入口", () => {
    renderShell();
    const nav = screen.getByLabelText("主导航");
    expect(withinNav(nav, "工作空间")).toBe(false);
    expect(withinNav(nav, "概览")).toBe(false);
    expect(withinNav(nav, "知识库")).toBe(true);
  });
});

function withinNav(nav: HTMLElement, label: string): boolean {
  return Array.from(nav.querySelectorAll("a")).some((a) => a.textContent === label);
}
