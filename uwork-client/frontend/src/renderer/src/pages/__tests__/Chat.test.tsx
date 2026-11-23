// T-a07 组件测试（US-CLI-53）：新会话空态（问候语＋预置问题＋输入框）、
// 打断按钮与「已打断」终态行、轮次消耗尾部（H-5：按服务端真形 type 字段匹配
// me/ledger 行并显示数值）、H-4 真实接线断言（挂载即 open、卸载即 close）。
// preload 桥打桩；ledger 桩形制对齐 MeBillingController（entry_type AS type）。

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Chat } from "../Chat";

type EventListener = (sessionId: string, event: Record<string, unknown>) => void;

function stubChat() {
  const listeners: EventListener[] = [];
  const open = vi.fn().mockResolvedValue({ ok: true });
  const close = vi.fn().mockResolvedValue({ ok: true });
  const send = vi.fn().mockResolvedValue({ status: 200, body: {} });
  const interrupt = vi.fn().mockResolvedValue({ status: 200, body: { settled: true } });
  vi.stubGlobal("uwork", {
    billing: {
      // 服务端真形：MeBillingController 输出 entry_type AS type（§5.9 me/ledger）
      ledger: () =>
        Promise.resolve({
          status: 200,
          body: {
            items: [
              { type: "expire", credits: "3.00", precision: "final" },
              { type: "consume", credits: "12.51", precision: "final" },
            ],
          },
        }),
    },
    chat: {
      open,
      close,
      send,
      interrupt,
      onEvent: (listener: EventListener) => {
        listeners.push(listener);
        return () => {};
      },
    },
  });
  const emit = (sessionId: string, event: Record<string, unknown>) => {
    for (const listener of listeners) listener(sessionId, event);
  };
  return { open, close, send, interrupt, emit };
}

describe("Chat 会话工作台（T-a07）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("新会话空态：问候语＋预置问题＋输入框（不设独立欢迎页）", () => {
    stubChat();
    render(<Chat sessionId={null} agentId={null} />);
    expect(screen.getByText(/我是 UWork 工作台助手/)).toBeInTheDocument();
    expect(screen.getByText("预置问题")).toBeInTheDocument();
    expect(screen.getByText("帮我整理这份会议纪要的待办事项")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("请先选择或创建会话")).toBeInTheDocument();
  });

  it("H-4 真实接线：带路由参数挂载即开启 SSE 流，卸载即关闭", async () => {
    const stub = stubChat();
    const { unmount } = render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    await waitFor(() => expect(stub.open).toHaveBeenCalledWith("s-chat-1", "agent-1"));
    expect(stub.close).not.toHaveBeenCalled();
    unmount();
    await waitFor(() => expect(stub.close).toHaveBeenCalledWith("s-chat-1"));
    // 无参形态（裸 /chat 空态）不开流
    stub.open.mockClear();
    render(<Chat sessionId={null} agentId={null} />);
    await act(async () => {});
    expect(stub.open).not.toHaveBeenCalled();
  });

  it("流式进行中可打断；打断受理后渲染「已打断」终态行", async () => {
    const stub = stubChat();
    render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    // 触发一轮：流式开始 → 停止按钮出现
    act(() => {
      stub.emit("s-chat-1", { kind: "reply_started" });
      stub.emit("s-chat-1", { kind: "text", payload: { text: "正在生成回复……" } });
    });
    expect(await screen.findByText("正在生成回复……")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /打断当前轮/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /打断当前轮/ }));
    await waitFor(() => expect(stub.interrupt).toHaveBeenCalledWith("s-chat-1", "agent-1"));
    // 打断受理 → 合成终态事件驱动「已打断」终态行
    act(() => {
      stub.emit("s-chat-1", { kind: "uwork.interrupted", payload: { settled: true } });
    });
    expect(await screen.findByText(/已打断/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /打断当前轮/ })).not.toBeInTheDocument();
    // 轮次消耗尾部占位可见（数据源随计费链接入）
    expect(screen.getByText(/本轮消耗：/)).toBeInTheDocument();
  });

  it("H-5 轮末消耗：按 type=consume 匹配最近结算行并显示数值与精度", async () => {
    const stub = stubChat();
    render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    act(() => {
      stub.emit("s-chat-1", { kind: "reply_started" });
      stub.emit("s-chat-1", { kind: "text", payload: { text: "回复完成" } });
      stub.emit("s-chat-1", { kind: "reply_finished" });
    });
    // 数值来自 type=consume 行（12.51），非 expire 行（3.00）；精度实测
    expect(await screen.findByText("本轮消耗：12.51 积分（实测）")).toBeInTheDocument();
  });

  it("预置问题点击即发送一轮", async () => {
    const stub = stubChat();
    render(<Chat sessionId="s-chat-1" agentId="agent-1" />);
    fireEvent.click(screen.getByText("把这份通知改写为正式公文口径"));
    await waitFor(() =>
      expect(stub.send).toHaveBeenCalledWith(
        "s-chat-1",
        "agent-1",
        "把这份通知改写为正式公文口径",
      ),
    );
    expect(await screen.findByText("把这份通知改写为正式公文口径")).toBeInTheDocument();
  });
});
