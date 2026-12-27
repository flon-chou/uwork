// Task 18 红测：任务与工作空间永久删除前端（计划 §20 Step 1 三用例形状；设计 §14.6 界面善后）。
// ①空间确认弹窗显示任务数且不要求输入名称（普通危险确认，「永久删除」可用）；
// ②删除当前打开任务后走同一套清场（abort/关 relay/清 store/释放 owner）并回 /chat 草稿；
// ③delete_block_reason 非空时删除入口禁用并显示对应原因（会话进行中/正在编辑/正在结算）。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../shared/chat-events";
import { authStore } from "../../authStore";
import ChatWorkspace from "../../pages/chat/ChatWorkspace";
import { SessionTree } from "../SessionTree";

const model = (id: string, available = true) => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, has_official_card: true,
});

interface DeleteHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
  workspace: Record<string, ReturnType<typeof vi.fn>>;
  attachments: Record<string, ReturnType<typeof vi.fn>>;
}

const SNAPSHOT_404 = { status: 404, body: { detail: "no session" } };

function sessionRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    session_id: id, agent_id: "a1", name: `任务 ${id}`, updated_at: "2026-11-30T07:00:00Z",
    status: "idle", model: "m-a", delete_block_reason: null, ...extra,
  };
}

function spaceRow(extra: Record<string, unknown> = {}) {
  return {
    space_id: "sp-1", name: "项目空间", icon: null, color: null,
    sessions: [], session_count: 3, ...extra,
  };
}

function installBridge(options: {
  listSessions?: unknown;
  snapshot?: unknown;
  deleteSession?: unknown;
  deleteSpace?: unknown;
} = {}): DeleteHarness {
  const listeners = new Set<(envelope: StreamEnvelope) => void>();
  const chat = {
    send: vi.fn().mockResolvedValue({
      status: 200, body: { status: "accepted", session_id: "s-new", agent_id: "agent-new" },
    }),
    snapshot: (options.snapshot as ReturnType<typeof vi.fn>) ?? vi.fn().mockResolvedValue(SNAPSHOT_404),
    history: vi.fn().mockResolvedValue({
      status: 200, body: { messages: [], event_cursor: null, has_more: false },
    }),
    open: vi.fn().mockResolvedValue({ ok: true, stream_id: "st-1" }),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    getRound: vi.fn().mockResolvedValue({ status: 404, body: { detail: "none" } }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    reconcile: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    editAndResend: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    getDispatch: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    setModel: vi.fn().mockResolvedValue({
      status: 200, body: { status: "applied", effective: { model: "m-b" } },
    }),
    listSessions: (options.listSessions as ReturnType<typeof vi.fn>)
      ?? vi.fn().mockResolvedValue({ status: 200, by_session: [], spaces: [] }),
    openExternal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    onStream: vi.fn((listener: (envelope: StreamEnvelope) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const workspace = {
    list: vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } }),
    folders: vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } }),
    update: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    archive: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    archiveSession: vi.fn().mockResolvedValue({ status: 204, body: {} }),
    convertDefault: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pickFolder: vi.fn().mockResolvedValue({ canceled: true, path: null }),
    create: vi.fn().mockResolvedValue({ status: 200, body: { id: "sp-new" } }),
    bindFolder: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    setPrimary: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    unbind: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    memories: vi.fn().mockResolvedValue({ status: 200, body: { memories: [] } }),
    memoryEntry: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    createMemory: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, indexUpdated: true } }),
    saveMemory: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, indexUpdated: true } }),
    deleteMemory: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, indexUpdated: true } }),
    clearMemories: vi.fn().mockResolvedValue({ status: 200, body: { ok: true, indexUpdated: true } }),
    dream: vi.fn().mockResolvedValue({ status: 200, body: { ran: false } }),
    deleteSession: (options.deleteSession as ReturnType<typeof vi.fn>)
      ?? vi.fn().mockResolvedValue({ status: 204, body: {} }),
    deleteSpace: (options.deleteSpace as ReturnType<typeof vi.fn>)
      ?? vi.fn().mockResolvedValue({ status: 204, body: {} }),
  };
  const attachments = {
    setOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: [] } }),
    pick: vi.fn().mockResolvedValue({
      status: 200, canceled: false, attachments: [], directories: [],
    }),
    remove: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    onChanged: vi.fn(() => () => {}),
  };
  vi.stubGlobal("uwork", {
    chat, workspace, attachments,
    settings: {
      models: vi.fn().mockResolvedValue({ overlay_available: true, models: [model("m-a"), model("m-b")] }),
      getLastModel: vi.fn().mockResolvedValue({ model_id: null }),
      setLastModel: vi.fn().mockResolvedValue({ ok: true }),
      getAppearance: vi.fn().mockResolvedValue({ selection: "system" }),
      setAppearance: vi.fn().mockResolvedValue({ selection: "system", recovered: false }),
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    billing: { ledger: vi.fn().mockResolvedValue({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }) },
    auth: { getLastAccount: vi.fn().mockResolvedValue({ email: null }) },
    app: { dataRoot: vi.fn().mockResolvedValue("/tmp/uwork") },
  });
  return { chat, workspace, attachments };
}

function LocationProbe(): React.ReactNode {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderDeleteWorkbench(initialEntry = "/chat"): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AntdApp>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            {/* 侧栏（AppShell 同位）与工作台同树渲染：删除当前任务后能观察到清场与导航 */}
            <Route path="/chat/*" element={
              <>
                <SessionTree collapsed={false} />
                <ChatWorkspace />
                <LocationProbe />
              </>
            } />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

const SESSION_SNAPSHOT = {
  status: 200,
  body: {
    session_id: "s-del", agent_id: "a1", editing: false, active_edit: null,
    lifecycle: "completed", event_cursor: "cursor-1",
    messages: [
      { message_id: "u-1", role: "user", blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
      { message_id: "a-1", role: "assistant", blocks: [{ type: "text", id: "b-2", markdown: "历史回答", stream_state: "done" }] },
    ],
  },
};

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({
    matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  authStore.set(null);
});

describe("SessionTree 永久删除（Task 18）", () => {
  it("空间确认弹窗显示任务数且不要求输入名称，「永久删除」可用", async () => {
    installBridge({ listSessions: vi.fn().mockResolvedValue({
      status: 200, by_session: [], spaces: [spaceRow()],
    }) });
    renderDeleteWorkbench();
    await userEvent.click(await screen.findByRole("button", { name: "空间操作 项目空间" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除工作空间" });
    expect(within(dialog).getByText("将永久删除该空间及其中 3 个任务，删除后不可恢复。")).toBeInTheDocument();
    expect(within(dialog).getByText("空间的记忆目录会一并清理；将解除该空间与知识库的绑定，且不删除知识库本体与文档；用户磁盘文件不会被删除。")).toBeInTheDocument();
    // 普通危险确认：不要求输入空间名称
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /永\s*久\s*删\s*除/ })).toBeEnabled();
  });

  it("删除当前任务后走同一套清场：关 relay、清 store、释放 owner 并回 /chat", async () => {
    const bridge = installBridge({
      listSessions: vi.fn().mockResolvedValue({
        status: 200, by_session: [sessionRow("s-del")], spaces: [],
      }),
      snapshot: vi.fn().mockResolvedValue(SESSION_SNAPSHOT),
      deleteSession: vi.fn().mockResolvedValue({ status: 204, body: {} }),
    });
    renderDeleteWorkbench("/chat/s-del/a1");
    expect(await screen.findByText("历史问题")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "会话操作 任务 s-del" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    const dialog = await screen.findByRole("dialog", { name: "永久删除任务" });
    await userEvent.click(within(dialog).getByRole("button", { name: /永\s*久\s*删\s*除/ }));
    await waitFor(() => expect(bridge.workspace.deleteSession).toHaveBeenCalledWith("s-del"));
    // 同一套清场：关 relay、释放 owner（附件清理）、回 /chat 草稿
    await waitFor(() => expect(bridge.chat.close).toHaveBeenCalledWith({ session_id: "s-del", stream_id: "st-1" }));
    await waitFor(() => expect(bridge.attachments.cleanupOwner).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat"));
    // store 清空：会话消息不再渲染；成功回执可达（确认弹窗关闭动画在 jsdom 不收尾，不作断言面）
    await waitFor(() => expect(screen.queryByText("历史问题")).not.toBeInTheDocument());
    expect(await screen.findByText("任务已永久删除")).toBeInTheDocument();
  });

  it("delete_block_reason 非空时删除入口禁用并显示对应原因", async () => {
    installBridge({ listSessions: vi.fn().mockResolvedValue({
      status: 200,
      by_session: [
        sessionRow("s-run", { delete_block_reason: "in_flight" }),
        sessionRow("s-edit", { delete_block_reason: "editing" }),
        sessionRow("s-settle", { delete_block_reason: "settling" }),
        sessionRow("s-ok"),
      ],
      spaces: [],
    }) });
    renderDeleteWorkbench();
    await screen.findByText("任务 s-run");
    const expectBlocked = async (id: string, label: string) => {
      await userEvent.click(screen.getByRole("button", { name: `会话操作 任务 ${id}` }));
      const item = await screen.findByRole("menuitem", { name: `删除（${label}）` });
      expect(item).toHaveClass("ant-dropdown-menu-item-disabled");
      // 收起菜单，避免下一段断言被上一个下拉干扰
      await userEvent.click(document.body);
    };
    await expectBlocked("s-run", "会话进行中");
    await expectBlocked("s-edit", "正在编辑");
    await expectBlocked("s-settle", "正在结算");
    await userEvent.click(screen.getByRole("button", { name: "会话操作 任务 s-ok" }));
    const item = await screen.findByRole("menuitem", { name: "删除" });
    expect(item).not.toHaveClass("ant-dropdown-menu-item-disabled");
    await userEvent.click(item);
    const dialog = await screen.findByRole("dialog", { name: "永久删除任务" });
    expect(within(dialog).queryByRole("textbox")).not.toBeInTheDocument();
  });
});
