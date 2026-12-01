// Task 16 红测：编辑截断重发前端（计划 §18 Step1 两用例形状；设计 §9.1）。
// ①请求期间保留稳定旧视图，accepted 后经快照附着新回复；
// ②unknown 仅显示「正在核对」：不截断旧消息、不自动重发、入口禁用并周期重读快照（T15 P2-4）。

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ChatWorkspace from "../ChatWorkspace";
import { EDIT_POLL_INTERVAL_MS } from "../useActiveChat";
import { authStore } from "../../../authStore";

const model = (id: string, available = true) => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_tokens: 102400,
  level_map: {}, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

interface EditHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
}

function stubBridge(): EditHarness {
  const chat: Record<string, ReturnType<typeof vi.fn>> = {
    send: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted", session_id: "s-edit", agent_id: "agent-1" } }),
    snapshot: vi.fn().mockResolvedValue({ status: 404, body: { detail: "no session" } }),
    history: vi.fn().mockResolvedValue({ status: 200, body: { messages: [], event_cursor: null, has_more: false } }),
    open: vi.fn().mockResolvedValue({ ok: true, stream_id: "st-edit" }),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    getRound: vi.fn().mockResolvedValue({ status: 404, body: { detail: "none" } }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    reconcile: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    setModel: vi.fn().mockResolvedValue({ status: 200, body: { status: "applied", effective: { model: "m-a" } } }),
    listSessions: vi.fn().mockResolvedValue({ status: 200, by_session: [], spaces: [] }),
    openExternal: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    editAndResend: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    onStream: vi.fn(() => () => {}),
  };
  vi.stubGlobal("uwork", {
    chat,
    settings: {
      models: vi.fn().mockResolvedValue({ overlay_available: true, models: [model("m-a")] }),
      getLastModel: vi.fn().mockResolvedValue({ model_id: null }),
      setLastModel: vi.fn().mockResolvedValue({ ok: true }),
      getAppearance: vi.fn().mockResolvedValue({ selection: "system" }),
      setAppearance: vi.fn().mockResolvedValue({ selection: "system", recovered: false }),
    },
    workspace: {
      list: vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } }),
      folders: vi.fn().mockResolvedValue({ status: 200, body: { folders: [] } }),
    },
    attachments: {
      setOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      list: vi.fn().mockResolvedValue({ status: 200, body: { attachments: [] } }),
      pick: vi.fn().mockResolvedValue({ status: 200, canceled: false, attachments: [], directories: [] }),
      remove: vi.fn().mockResolvedValue({ status: 200, body: {} }),
      onChanged: vi.fn(() => () => {}),
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    billing: { ledger: vi.fn().mockResolvedValue({ status: 200, body: { page: 0, size: 20, total: 0, items: [] } }) },
    auth: { getLastAccount: vi.fn().mockResolvedValue({ email: null }) },
    app: { dataRoot: vi.fn().mockResolvedValue("/tmp/uwork") },
  });
  return { chat };
}

/** 稳定快照（editing=false，消息完整渲染）与编辑期快照（editing=true＋active_edit）。 */
function stableSnapshot(messages: unknown[]): { status: number; body: Record<string, unknown> } {
  return {
    status: 200,
    body: {
      session_id: "s-edit", agent_id: "agent-1", editing: false, active_edit: null,
      lifecycle: "completed", event_cursor: "cursor-edit", model_id: "m-a",
      messages,
    },
  };
}

function editingSnapshot(activeEdit: Record<string, unknown>): { status: number; body: Record<string, unknown> } {
  return {
    status: 200,
    body: {
      session_id: "s-edit", agent_id: "agent-1", editing: true, active_edit: activeEdit,
      lifecycle: "completed", event_cursor: "cursor-edit", model_id: "m-a",
      messages: [],
    },
  };
}

const OLD_VIEW = [
  { message_id: "u-1", role: "user", client_message_id: "cm-old",
    blocks: [{ type: "text", id: "b-1", markdown: "旧问题", stream_state: "done" }] },
  { message_id: "a-1", role: "assistant",
    blocks: [{ type: "text", id: "b-2", markdown: "旧回答", stream_state: "done" }] },
];

const NEW_VIEW = [
  { message_id: "u-2", role: "user", client_message_id: "cm-new",
    blocks: [{ type: "text", id: "b-3", markdown: "新问题", stream_state: "done" }] },
  { message_id: "a-2", role: "assistant",
    blocks: [{ type: "text", id: "b-4", markdown: "新回复", stream_state: "done" }] },
];

function renderEditWorkspace(): void {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/chat/s-edit/agent-1"]}>
        <Routes>
          <Route path="/chat/*" element={<ChatWorkspace />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 进入编辑模式并把输入改写为指定文本（等待会话与模型就绪后再交互）。 */
async function startEditAndType(harness: EditHarness, text: string): Promise<void> {
  const user = userEvent.setup();
  renderEditWorkspace();
  await waitFor(() => expect(screen.getByText("旧回答")).toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: "重新编辑" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "重新编辑" }));
  const textbox = screen.getByRole("textbox", { name: "输入问题或任务" });
  await user.clear(textbox);
  await user.type(textbox, text);
  await waitFor(() => expect(screen.getByRole("button", { name: "发送" })).toBeEnabled());
  void harness;
}

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("编辑截断重发（设计 §9.1）", () => {
  it("保留稳定旧视图，accepted 后经快照附着新回复", async () => {
    const harness = stubBridge();
    harness.chat.snapshot.mockResolvedValue(stableSnapshot(OLD_VIEW));
    let resolveEdit: ((value: unknown) => void) | null = null;
    harness.chat.editAndResend.mockImplementation(
      () => new Promise((resolve) => { resolveEdit = resolve; }),
    );
    await startEditAndType(harness, "新问题");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "发送" }));

    // 请求在途：不乐观截断（旧回答仍在）、走独立桥而非普通 send、显示恢复编辑且发送禁用
    expect(screen.getByText("旧回答")).toBeInTheDocument();
    expect(screen.getByText("旧问题")).toBeInTheDocument();
    expect(screen.getByText("正在恢复编辑")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(harness.chat.send).not.toHaveBeenCalled();
    expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1);
    const command = harness.chat.editAndResend.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(command.target_message_id).toBe("u-1");
    expect(command.session_id).toBe("s-edit");
    expect(command.payload).toMatchObject({ text: "新问题", model_id: "m-a" });
    expect(command.client_message_id).not.toBe("cm-old"); // 新生成 cmid

    // 放行 accepted：前端主动拉稳定快照（不依赖 relay），旧视图被新视图替换
    harness.chat.snapshot.mockResolvedValueOnce(stableSnapshot(NEW_VIEW));
    (resolveEdit as ((value: unknown) => void) | null)?.({
      status: 200, body: { status: "accepted", client_message_id: "cm-new" },
    });
    await waitFor(() => expect(screen.queryByText("旧回答")).not.toBeInTheDocument());
    expect(screen.getByText("新问题")).toBeInTheDocument();
    expect(screen.getByText("新回复")).toBeInTheDocument();
    expect(screen.queryByText("正在恢复编辑")).not.toBeInTheDocument();
    // 编辑锁已释放：再编辑入口恢复可用（发送按钮因输入已清空自然置灰）
    expect(screen.getByRole("button", { name: "重新编辑" })).toBeEnabled();
    // accepted 收口后重挂 relay（新 stream 代际），渲染层不重发编辑
    expect(harness.chat.open).toHaveBeenCalled();
    expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1);
  });

  it("编辑失败（409）后对账快照并重挂 relay，会话不失活（复审 P2-2）", async () => {
    const harness = stubBridge();
    harness.chat.snapshot.mockResolvedValue(stableSnapshot(OLD_VIEW));
    harness.chat.editAndResend.mockResolvedValue({
      status: 409, body: { code: "CHAT_EDIT_CONFLICT", message: "编辑冲突" },
    });
    await startEditAndType(harness, "换个措辞");
    const snapshotCallsBefore = harness.chat.snapshot.mock.calls.length;
    const openCallsBefore = harness.chat.open.mock.calls.length;
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "发送" }));

    // 失败收尾：恢复横幅消失、旧视图保持、对账快照重读并重挂 relay
    await waitFor(() => expect(screen.queryByText("正在恢复编辑")).not.toBeInTheDocument());
    expect(harness.chat.snapshot.mock.calls.length).toBeGreaterThan(snapshotCallsBefore);
    expect(harness.chat.open.mock.calls.length).toBeGreaterThan(openCallsBefore);
    expect(screen.getByText("旧回答")).toBeInTheDocument();
    expect(screen.getByText("旧问题")).toBeInTheDocument();
    expect(harness.chat.send).not.toHaveBeenCalled(); // 失败不转普通重发
    expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1);
  });

  it("unknown 仅显示「正在核对」：不截断旧消息、不自动重发、入口禁用并周期重读快照", async () => {
    const harness = stubBridge();
    harness.chat.snapshot.mockResolvedValue(stableSnapshot(OLD_VIEW));
    harness.chat.editAndResend.mockResolvedValue({
      status: 200, body: { status: "unknown", client_message_id: "cm-new" },
    });
    await startEditAndType(harness, "新问题");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "发送" }));
    // 编辑期内快照屏障持续返回 editing＋active_edit（unknown 不释放编辑锁）
    harness.chat.snapshot.mockResolvedValue(
      editingSnapshot({ client_message_id: "cm-new", target_message_id: "u-1", status: "unknown" }),
    );

    await waitFor(() => expect(screen.getByText("正在核对")).toBeInTheDocument());
    // 旧视图保持稳定（不截断、不渲染部分历史）
    expect(screen.getByText("旧回答")).toBeInTheDocument();
    expect(screen.getByText("旧问题")).toBeInTheDocument();
    expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1); // 不自动重发
    expect(screen.getByRole("button", { name: "发送" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重新编辑" })).toBeDisabled();

    // P2-4：unknown 收口只能靠持续轮询 snapshot——至少再读一次且保持恢复态
    const snapshotCalls = harness.chat.snapshot.mock.calls.length;
    const openCallsAtUnknown = harness.chat.open.mock.calls.length; // 挂载期 switchTo 已挂流
    await waitFor(
      () => expect(harness.chat.snapshot.mock.calls.length).toBeGreaterThan(snapshotCalls),
      { timeout: EDIT_POLL_INTERVAL_MS + 3000 },
    );
    expect(screen.getByText("正在核对")).toBeInTheDocument();
    expect(screen.getByText("旧回答")).toBeInTheDocument();
    expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1);
    expect(harness.chat.open.mock.calls.length).toBe(openCallsAtUnknown); // 未知期不挂新流

    // 快照恢复稳定（editing 消失）→ 应用新视图并清除恢复态
    harness.chat.snapshot.mockResolvedValue(stableSnapshot(NEW_VIEW));
    await waitFor(() => expect(screen.queryByText("正在核对")).not.toBeInTheDocument(), {
      timeout: EDIT_POLL_INTERVAL_MS + 3000,
    });
    expect(screen.getByText("新问题")).toBeInTheDocument();
    expect(screen.getByText("新回复")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新编辑" })).toBeEnabled();
    expect(harness.chat.open.mock.calls.length).toBeGreaterThan(openCallsAtUnknown); // 收口后重挂 relay
  }, 20000);
});
