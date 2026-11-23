// T-a02 组件测试（US-CLI-11/16；§8.6）：两组分组渲染、空态入口、收起交互。
// preload 桥（window.uwork）打桩——workspace.list 返回内核 GET /v1/spaces 投影。
// H-4 生产接线：工作空间页「进入会话」创建（或复用）会话后进参数路由。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Workspace } from "../Workspace";
import type { AuthCallResult } from "../../api";

const ok = (body: AuthCallResult["body"]): Promise<AuthCallResult> =>
  Promise.resolve({ status: 200, body });

function stubWorkspace(
  spaces: Array<Record<string, unknown>>,
  memories?: Array<Record<string, unknown>>,
  org?: { role: string; organization_id: string } | null,
) {
  vi.stubGlobal("uwork", {
    workspace: {
      list: () => ok({ spaces }),
      create: () => ok({}),
      rename: () => ok({}),
      convertDefault: () => ok({}),
      archive: () => ok({}),
      folders: () => ok({ folders: [] }),
      bindFolder: () => ok({}),
      setPrimary: () => ok({}),
      unbind: () => ok({}),
      memories: () => ok({ memories: memories ?? [] }),
      deleteMemory: () => ok({}),
      dream: () => ok({ ran: true, reason: "已触发整理（auto_dream）" }),
      migrate: () => ok({}),
    },
    org: {
      me: () =>
        org
          ? ok(org)
          : Promise.resolve({ status: 200, body: {} }),
    },
    // H-4：进入会话桩（创建/复用会话→参数路由）
    chat: {
      enter: (options?: { spaceId?: string }) =>
        Promise.resolve({
          status: 200,
          session_id: "sess-w1",
          agent_id: "agent-w1",
          created: true,
          ...(options?.spaceId !== undefined ? { bind_status: 200 } : {}),
        }),
    },
  });
}

function renderWorkspace(ui?: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        {ui ?? <Workspace />}
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Workspace 空间两组（T-a02）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("两组分组：按会话（默认空间平铺）与自定义空间各自渲染", async () => {
    stubWorkspace([
      { id: "sp-default-1", name: "默认空间 · 1", kind: "default", status: "active" },
      { id: "sp-normal-1", name: "政务文档", kind: "normal", status: "active" },
      { id: "sp-normal-2", name: "会议纪要", kind: "normal", status: "active" },
    ]);
    renderWorkspace();
    expect(await screen.findByText("默认空间 · 1")).toBeInTheDocument();
    expect(screen.getByText("政务文档")).toBeInTheDocument();
    expect(screen.getByText("会议纪要")).toBeInTheDocument();
    // 两个分组标题就位（§8.6 左侧两组）
    expect(screen.getByRole("button", { name: /按会话/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /自定义空间/ })).toBeInTheDocument();
  });

  it("空态：无自定义空间时空态文案与「新建空间」入口可见", async () => {
    stubWorkspace([
      { id: "sp-default-1", name: "默认空间 · 1", kind: "default", status: "active" },
    ]);
    renderWorkspace();
    expect(await screen.findByText("暂无自定义空间")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新建空间/ })).toBeInTheDocument();
  });

  it("收起交互：收起「自定义空间」后组内空间隐藏，另一组不受影响", async () => {
    stubWorkspace([
      { id: "sp-default-1", name: "默认空间 · 1", kind: "default", status: "active" },
      { id: "sp-normal-1", name: "政务文档", kind: "normal", status: "active" },
    ]);
    renderWorkspace();
    expect(await screen.findByText("政务文档")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /自定义空间/ }));
    expect(screen.queryByText("政务文档")).not.toBeInTheDocument();
    expect(screen.getByText("默认空间 · 1")).toBeInTheDocument(); // 上组不受影响
    // 再点恢复展开
    fireEvent.click(screen.getByRole("button", { name: /自定义空间/ }));
    expect(screen.getByText("政务文档")).toBeInTheDocument();
  });

  it("记忆面板（T-a06）：选中空间展示记忆卡片与「立即整理记忆」；不暴露记忆库物理路径", async () => {
    stubWorkspace(
      [{ id: "sp-normal-1", name: "政务文档", kind: "normal", status: "active" }],
      [
        {
          id: "node-001",
          kind: "digest",
          title: "项目口径摘要",
          content: "# 整理产物\n\n- 项目口径：政务文档优先\n",
          updated_at: "2026-11-23T00:00:00+00:00",
        },
        {
          id: "2026-11-23",
          kind: "daily",
          title: "日常记忆",
          content: "# 日常记忆\n\n- 张三偏好简洁文风\n",
          updated_at: "2026-11-23T01:00:00+00:00",
        },
      ],
    );
    const { container } = renderWorkspace();
    fireEvent.click(await screen.findByRole("button", { name: "政务文档" }));
    expect(await screen.findByText("项目口径摘要")).toBeInTheDocument();
    expect(screen.getByText("日常记忆")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /立即整理记忆/ })).toBeInTheDocument();
    // US-CLI-21：界面不暴露记忆库物理路径（.reme/绝对路径零出现）
    expect(container.innerHTML).not.toContain(".reme");
    expect(container.innerHTML).not.toMatch(/\/(Users|home|memory)\//);
  });

  it("BV-2 迁移入口：组织 member 隐藏、无组织/管理员可见", async () => {
    const spaces = [
      { id: "sp-a", name: "组织空间 A", kind: "normal", status: "active" },
      { id: "sp-b", name: "组织空间 B", kind: "normal", status: "active" },
    ];
    // member：入口隐藏（内核闸门 SPACE_MIGRATE_FORBIDDEN 双层之界面层）
    const { unmount } = (() => {
      stubWorkspace(spaces, undefined, { role: "member", organization_id: "org-1" });
      const r = renderWorkspace();
      return r;
    })();
    await screen.findByText("组织空间 A");
    expect(screen.queryByRole("button", { name: /迁移会话到此空间/ })).toBeNull();
    unmount();
    // admin：入口可见
    stubWorkspace(spaces, undefined, { role: "admin", organization_id: "org-1" });
    renderWorkspace();
    await screen.findByText("组织空间 A");
    expect(
      screen.getAllByRole("button", { name: /迁移会话到此空间/ }).length,
    ).toBeGreaterThan(0);
  });

  it("H-4 进入会话：空间行入口带 spaceId 调 chat.enter 并进参数路由", async () => {
    stubWorkspace([
      { id: "sp-normal-1", name: "政务文档", kind: "normal", status: "active" },
    ]);
    const enter = vi.fn().mockResolvedValue({
      status: 200,
      session_id: "sess-w1",
      agent_id: "agent-w1",
      created: true,
      bind_status: 200,
    });
    (window.uwork as unknown as { chat: { enter: typeof enter } }).chat = { enter };
    renderWorkspace(
      <Routes>
        <Route path="/" element={<Workspace />} />
        <Route
          path="/chat/:sessionId/:agentId"
          element={<div data-testid="chat-route-reached">会话工作台路由</div>}
        />
      </Routes>,
    );
    fireEvent.click(await screen.findByTestId("enter-chat-sp-normal-1"));
    await waitFor(() => expect(enter).toHaveBeenCalledWith({ spaceId: "sp-normal-1" }));
    expect(await screen.findByTestId("chat-route-reached")).toBeInTheDocument();
  });

  it("H-4 进入会话：页头入口不带空间绑定，同样进参数路由", async () => {
    stubWorkspace([]);
    const enter = vi.fn().mockResolvedValue({
      status: 200,
      session_id: "sess-w2",
      agent_id: "agent-w2",
      created: false,
    });
    (window.uwork as unknown as { chat: { enter: typeof enter } }).chat = { enter };
    renderWorkspace(
      <Routes>
        <Route path="/" element={<Workspace />} />
        <Route
          path="/chat/:sessionId/:agentId"
          element={<div data-testid="chat-route-reached">会话工作台路由</div>}
        />
      </Routes>,
    );
    fireEvent.click(await screen.findByTestId("enter-chat-header"));
    await waitFor(() => expect(enter).toHaveBeenCalledWith(undefined));
    expect(await screen.findByTestId("chat-route-reached")).toBeInTheDocument();
  });
});
