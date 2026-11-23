import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../Chat";
import { authStore } from "../../authStore";

type EventListener = (sessionId: string, event: Record<string, unknown>) => void;

const model = (id: string, available = true) => ({
  model_id: id, model_class: "openai_chat", label: id, status: "active",
  context_size: 100000, output_size: 10000, supports_thinking: false,
  thinking_forced: false, budget_only: false, is_available: available,
  unavailable_reason: available ? null : "模型下线", display_group: null,
  sort_order: 0, default_level: "off", default_window_ratio: 0.8,
  level_map: {}, thinking_ineffective_risk: false, price: null,
  slider_bounds: null, level_labels: {}, has_official_card: true,
});

function stubChat() {
  const listeners: EventListener[] = [];
  const open = vi.fn().mockResolvedValue({ ok: true });
  const close = vi.fn().mockResolvedValue({ ok: true });
  const history = vi.fn().mockResolvedValue({ status: 200, body: {
    messages: [], event_cursor: "cursor-1", is_running: false, has_more: false,
    model_id: "m-a",
  } });
  const send = vi.fn().mockResolvedValue({ status: 200, body: {
    session_id: "s-new", agent_id: "agent-new",
  } });
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: { settled: true } });
  const setModel = vi.fn().mockResolvedValue({ status: 200, body: {
    status: "applied", effective: { model: "m-b" },
  } });
  const modelConfig = vi.fn().mockResolvedValue({ status: 200, body: {
    config: { type: "uwork_gateway_credential", credential_id: "cred-1", model: "m-b", parameters: {} },
  } });
  const getLastModel = vi.fn().mockResolvedValue({ model_id: null });
  const setLastModel = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("uwork", {
    chat: {
      open, close, history, send, interrupt, setModel, modelConfig,
      onEvent: (listener: EventListener) => {
        listeners.push(listener);
        return () => {};
      },
    },
    settings: {
      models: vi.fn().mockResolvedValue({ overlay_available: true, models: [model("m-a"), model("m-b")] }),
      getLastModel, setLastModel,
    },
    org: { me: vi.fn().mockResolvedValue({ status: 200, body: { organization: null } }) },
    workspace: { list: vi.fn().mockResolvedValue({ status: 200, body: { spaces: [] } }) },
  });
  const emit = (sessionId: string, event: Record<string, unknown>) => {
    for (const listener of listeners) listener(sessionId, event);
  };
  return { open, close, history, send, interrupt, setModel, modelConfig, getLastModel, setLastModel, emit };
}

function renderChat(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/chat"]}>
        <Routes>
          <Route path="/chat" element={ui} />
          <Route path="/chat/:sessionId/:agentId" element={<div>会话已建立</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Chat 会话工作台", () => {
  beforeEach(() => authStore.set({ accountId: "account-a", email: "a@example.com" }));
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("新会话空态使用 Welcome 与 Prompts，输入框可用", async () => {
    stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    expect(screen.getByLabelText("新会话空态")).toBeInTheDocument();
    expect(screen.getByText("预置问题")).toBeInTheDocument();
    expect(await screen.findByPlaceholderText("输入内容，Enter 发送")).toBeEnabled();
  });

  it("挂载先读历史并以游标开流，卸载关闭", async () => {
    const stub = stubChat();
    const { unmount } = renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.history).toHaveBeenCalledWith({
      sessionId: "s-chat-1", agentId: "agent-1",
    }));
    await waitFor(() => expect(stub.open).toHaveBeenCalledWith("s-chat-1", "agent-1", null));
    unmount();
    expect(stub.close).toHaveBeenCalledWith("s-chat-1");
  });

  it("真实 REPLY_START/TEXT_BLOCK_DELTA/REPLY_END 形状驱动流式与终态", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => {
      stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正在生成" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复" });
    });
    expect((await screen.findAllByText("正在生成回复")).length).toBeGreaterThan(0);
    act(() => stub.emit("s-chat-1", { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }));
    expect(screen.queryByText("正在生成回复")).toBeInTheDocument();
  });

  it("REQUIRE_USER_CONFIRM 只显示暂停态与停止，不提供确认按钮", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => {
      stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" });
      stub.emit("s-chat-1", { type: "REQUIRE_USER_CONFIRM", reply_id: "r1" });
    });
    expect(await screen.findByText("等待工具确认")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "允许" })).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  });

  it("预置问题只填入输入框，不直接发送", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    fireEvent.click(await screen.findByText("把这份通知改写为正式公文口径"));
    expect(screen.getByPlaceholderText("输入内容，Enter 发送")).toHaveValue("把这份通知改写为正式公文口径");
    expect(stub.send).not.toHaveBeenCalled();
  });

  it("草稿发送携带 draftId 与模型，建立后进入会话路由", async () => {
    const stub = stubChat();
    renderChat(<Chat sessionId={null} agentId={null} />);
    const input = await screen.findByPlaceholderText("输入内容，Enter 发送");
    fireEvent.change(input, { target: { value: "首条消息" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(stub.send).toHaveBeenCalledTimes(1));
    expect(stub.send.mock.calls[0][0]).toMatchObject({
      text: "首条消息", modelId: "m-a", draftId: expect.any(String),
    });
    expect(await screen.findByText("会话已建立")).toBeInTheDocument();
  });

  it("草稿期切换模型按账号保存，已建立会话切换失败不改本地值", async () => {
    const stub = stubChat();
    const view = renderChat(<Chat sessionId={null} agentId={null} />);
    await userEvent.click(await screen.findByLabelText("模型"));
    const option = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((node) => node.textContent?.includes("m-b"));
    await userEvent.click(option as Element);
    await waitFor(() => expect(stub.setLastModel).toHaveBeenCalledWith("m-b"));
    view.unmount();

    stub.setModel.mockResolvedValue({ status: 409, body: { status: "conflict" } });
    renderChat(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await userEvent.click(await screen.findByLabelText("模型"));
    const conflictOption = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((node) => node.textContent?.includes("m-b"));
    await userEvent.click(conflictOption as Element);
    await waitFor(() => expect(stub.setModel).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("本轮不可切换，请结束后重试")).toBeInTheDocument();
    expect(stub.setModel).toHaveBeenCalledTimes(1);
  });
});
