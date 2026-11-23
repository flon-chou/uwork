import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../Chat";

type EventListener = (sessionId: string, event: Record<string, unknown>) => void;

function stubChat() {
  const listeners: EventListener[] = [];
  const open = vi.fn().mockResolvedValue({ ok: true });
  const close = vi.fn().mockResolvedValue({ ok: true });
  const history = vi.fn().mockResolvedValue({ status: 200, body: {
    messages: [], event_cursor: "cursor-1", is_running: false, has_more: false,
  } });
  const send = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: { settled: true } });
  vi.stubGlobal("uwork", {
    chat: {
      open, close, history, send, interrupt,
      onEvent: (listener: EventListener) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  const emit = (sessionId: string, event: Record<string, unknown>) => {
    for (const listener of listeners) listener(sessionId, event);
  };
  return { open, close, history, send, interrupt, emit };
}

describe("Chat 会话工作台", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("新会话空态使用 Welcome 与 Prompts，输入框可用", () => {
    stubChat();
    render(<Chat sessionId={null} agentId={null} />);
    expect(screen.getByLabelText("新会话空态")).toBeInTheDocument();
    expect(screen.getByText("预置问题")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("输入内容，Enter 发送")).toBeEnabled();
  });

  it("挂载先读历史并以游标开流，卸载关闭", async () => {
    const stub = stubChat();
    const { unmount } = render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.history).toHaveBeenCalledWith({
      sessionId: "s-chat-1", agentId: "agent-1",
    }));
    await waitFor(() => expect(stub.open).toHaveBeenCalledWith("s-chat-1", "agent-1", null));
    unmount();
    expect(stub.close).toHaveBeenCalledWith("s-chat-1");
  });

  it("真实 REPLY_START/TEXT_BLOCK_DELTA/REPLY_END 形状驱动流式与终态", async () => {
    const stub = stubChat();
    render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalled());
    act(() => {
      stub.emit("s-chat-1", { type: "REPLY_START", reply_id: "r1" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "正在生成" });
      stub.emit("s-chat-1", { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "回复" });
    });
    expect(await screen.findByText("正在生成回复")).toBeInTheDocument();
    act(() => stub.emit("s-chat-1", { type: "REPLY_END", reply_id: "r1", finished_reason: "completed" }));
    expect(screen.queryByText("正在生成回复")).toBeInTheDocument();
  });

  it("REQUIRE_USER_CONFIRM 只显示暂停态与停止，不提供确认按钮", async () => {
    const stub = stubChat();
    render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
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
    render(<Chat sessionId={null} agentId={null} />);
    fireEvent.click(screen.getByText("把这份通知改写为正式公文口径"));
    expect(screen.getByPlaceholderText("输入内容，Enter 发送")).toHaveValue("把这份通知改写为正式公文口径");
    expect(stub.send).not.toHaveBeenCalled();
  });
});
