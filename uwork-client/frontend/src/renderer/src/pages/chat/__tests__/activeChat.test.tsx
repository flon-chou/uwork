// Task 11 红测：单活动槽、草稿迁移、外部切换屏障、重连退避、停止一次收口、切账号 clear
// （计划 Step 5/6 形状；chat.ts relay 接线的等价行为路径在 renderer 侧覆盖）。

import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../../shared/chat-events";
import { authStore } from "../../../authStore";
import ChatWorkspace from "../ChatWorkspace";
import { EDIT_POLL_INTERVAL_MS, useActiveChat } from "../useActiveChat";
import type { UseActiveChatApi } from "../useActiveChat";

// —— 桥桩 ——
interface BridgeHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
  attachments: Record<string, ReturnType<typeof vi.fn>>;
  emit: (envelope: StreamEnvelope) => void;
  listeners: Set<(envelope: StreamEnvelope) => void>;
}

function installBridge(): BridgeHarness {
  const listeners = new Set<(envelope: StreamEnvelope) => void>();
  const chat = {
    send: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    snapshot: vi.fn().mockResolvedValue({ status: 404, body: { detail: "no session" } }),
    open: vi.fn().mockResolvedValue({ ok: false }),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    getRound: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    onStream: vi.fn((listener: (envelope: StreamEnvelope) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  const attachments = {
    clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
    cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
  };
  vi.stubGlobal("uwork", { chat, attachments });
  return { chat, attachments, emit: (envelope) => listeners.forEach((listener) => listener(envelope)), listeners };
}

function accepted(sessionId: string, agentId: string) {
  return { status: 200, body: { status: "accepted", session_id: sessionId, agent_id: agentId } };
}

function envelope(
  sessionId: string, streamId: string, seq: number,
  event: StreamEnvelope["event"],
): StreamEnvelope {
  return { stream_id: streamId, seq, event_id: `e-${seq}`, session_id: sessionId, event };
}

const SESSION_SNAPSHOT = {
  status: 200,
  body: {
    session_id: "sess-2", agent_id: "agent-2", editing: false, active_edit: null,
    lifecycle: "completed", event_cursor: "cursor-2",
    messages: [
      { message_id: "u-1", role: "user", blocks: [{ type: "text", id: "b-1", markdown: "历史问题", stream_state: "done" }] },
      { message_id: "a-1", role: "assistant", blocks: [{ type: "text", id: "b-2", markdown: "历史回答", stream_state: "done" }] },
    ],
  },
};

// —— 渲染挂具（路由参数层之上消费 hook；记录导航结果）——
let latestChat: UseActiveChatApi | null = null;
let latestPath = "";

function Harness(): null {
  const chat = useActiveChat();
  const location = useLocation();
  latestChat = chat;
  latestPath = location.pathname;
  return null;
}

function mountChat(): void {
  render(
    <MemoryRouter initialEntries={["/chat"]}>
      <Routes>
        <Route path="/chat" element={<Harness />} />
        <Route path="/chat/:sessionId/:agentId" element={<Harness />} />
      </Routes>
    </MemoryRouter>,
  );
}

function chat(): UseActiveChatApi {
  if (latestChat === null) throw new Error("hook 未挂载");
  return latestChat;
}

async function sendAccepted(harness: BridgeHarness, sessionId = "sess-1", agentId = "agent-1"): Promise<string> {
  harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
  let cmid = "";
  harness.chat.send.mockImplementation((input: { client_message_id: string }) => {
    cmid = input.client_message_id;
    return Promise.resolve(accepted(sessionId, agentId));
  });
  act(() => { chat().send({ text: "你好", modelId: "m-1", attachmentIds: [] }); });
  await waitFor(() => expect(harness.chat.open).toHaveBeenCalled());
  return cmid;
}

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  authStore.set(null);
});

describe("useActiveChat 单活动槽", () => {
  it("草稿首轮 send 建会话后迁移 owner/session 且不清 store", async () => {
    const harness = installBridge();
    mountChat();
    const cmid = await sendAccepted(harness);
    expect(chat().activeSession).toMatchObject({ session_id: "sess-1", agent_id: "agent-1" });
    expect(chat().activeOwner).toMatchObject({ owner_type: "session", owner_id: "sess-1" });
    // 迁移不重建 store：本地 user 消息＋assistant 占位仍在，且占位不重复
    const messages = chat().messages;
    expect(messages).toHaveLength(2);
    expect(messages[0]?.message.role).toBe("user");
    expect(messages[0]?.message.client_message_id).toBe(cmid);
    const assistants = messages.filter((info) => info.message.role === "assistant");
    expect(assistants).toHaveLength(1);
    // replace 导航到会话路由
    await waitFor(() => expect(latestPath).toBe("/chat/sess-1/agent-1"));

    // dispatch_started 归并占位：回填 reply_id，不建第二气泡
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-1" },
      }));
    });
    const merged = chat().messages.filter((info) => info.message.role === "assistant");
    expect(merged).toHaveLength(1);
    expect(merged[0]?.message.reply_id).toBe("r-1");
    expect(merged[0]?.message.message_id).toBe("r-1");

    // REPLY_END 终态归并后请求收口
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 2, {
        type: "REPLY_END", reply_id: "r-1", finished_reason: "completed",
      }));
    });
    await waitFor(() => expect(chat().isRequesting).toBe(false));
    expect(merged.length).toBe(1);
    expect(harness.chat.attachReady).toHaveBeenCalledWith("st-1");
  });

  it("send unknown 不重试且占位转 error", async () => {
    const harness = installBridge();
    harness.chat.send.mockResolvedValue({
      status: 200, body: { status: "unknown", error_code: "CHAT_RESULT_UNKNOWN" },
    });
    mountChat();
    act(() => { chat().send({ text: "你好", modelId: "m-1", attachmentIds: [] }); });
    await waitFor(() => expect(harness.chat.send).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(harness.chat.send).toHaveBeenCalledTimes(1);
    expect(harness.chat.open).not.toHaveBeenCalled();
    await waitFor(() => {
      const assistant = chat().messages.find((info) => info.message.role === "assistant");
      expect(assistant?.status).toBe("error");
    });
  });

  it("外部切换屏障：abort → 等 isRequesting=false → snapshot → setMessages → open/attachReady", async () => {
    const harness = installBridge();
    let resolveSend: ((value: unknown) => void) | null = null;
    harness.chat.send.mockImplementation(
      () => new Promise((resolve) => { resolveSend = resolve; }),
    );
    mountChat();
    act(() => { chat().send({ text: "在途", modelId: "m-1", attachmentIds: [] }); });
    await waitFor(() => expect(harness.chat.send).toHaveBeenCalledTimes(1));
    expect(chat().isRequesting).toBe(true);
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });

    let switched = false;
    act(() => { void chat().switchTo("sess-2", "agent-2").then(() => { switched = true; }); });
    // 屏障期间不 snapshot
    expect(harness.chat.snapshot).not.toHaveBeenCalled();
    await waitFor(() => expect(harness.chat.snapshot).toHaveBeenCalledWith("sess-2"));
    // 屏障放行后补发在途 send 的受理结果（闭包内赋值，TS 需显式放窄）
    (resolveSend as ((value: unknown) => void) | null)?.({ status: 200, body: {} });
    await waitFor(() => expect(switched).toBe(true));
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-2", agent_id: "agent-2", after: "cursor-2" }),
    );
    expect(harness.chat.attachReady).toHaveBeenCalledWith("st-2");
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(["u-1", "a-1"]);
    expect(chat().activeSession).toMatchObject({ session_id: "sess-2" });
    expect(chat().transport).toBe("connected");
  });

  it("TRANSPORT_ERROR 按 1s/2s 退避重连：失败续退避，snapshot 对账后新 stream_id 挂流", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => {
      await chat().switchTo("sess-2", "agent-2");
    });
    expect(harness.chat.open).toHaveBeenCalledTimes(1);
    // 第 1 次重连失败（open 不 ok）→ 续退避；第 2 次成功
    let streamSeq = 2;
    harness.chat.open.mockImplementationOnce(async () => ({ ok: false }))
      .mockImplementation(async () => ({ ok: true, stream_id: `st-${streamSeq++}` }));
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("offline"); // 断线即 offline（P2④：transport 状态合一，offline 可达）
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.snapshot).toHaveBeenCalledTimes(2); // 重连前对账
    expect(harness.chat.open).toHaveBeenCalledTimes(2);
    expect(chat().transport).toBe("offline"); // 第 1 次重连失败：仍 offline 等待下次退避
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // 退避升级 2s
    expect(harness.chat.open).toHaveBeenCalledTimes(3);
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-2");
    expect(chat().transport).toBe("connected");
    // 新一轮断线：重连成功后退避复位，1s 重连
    act(() => {
      harness.emit(envelope("sess-2", "st-2", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("offline");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.open).toHaveBeenCalledTimes(4);
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-3");
    expect(chat().transport).toBe("connected");
  });

  it("stop 一次收口：abort+interrupt+close 后 snapshot 重新 attach；重复 stop 不重复 interrupt", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    harness.chat.snapshot.mockResolvedValue({ ...SESSION_SNAPSHOT, body: { ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1", event_cursor: "cursor-1" } });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-9" });
    await act(async () => { await chat().stop(); });
    expect(harness.chat.interrupt).toHaveBeenCalledTimes(1);
    expect(harness.chat.interrupt).toHaveBeenCalledWith("sess-1", "agent-1");
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "sess-1" }));
    expect(harness.chat.snapshot).toHaveBeenCalledWith("sess-1");
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-9");
    await act(async () => { await chat().stop(); });
    expect(harness.chat.interrupt).toHaveBeenCalledTimes(1);
  });

  it("切账号 clear：清空 store/会话并接线 attachments.clearOwner", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    expect(chat().messages).toHaveLength(2);
    act(() => { authStore.set({ accountId: "account-b", email: "b@example.com" }); });
    await waitFor(() => expect(chat().messages).toHaveLength(0));
    expect(chat().activeSession).toBeNull();
    expect(chat().activeOwner).toMatchObject({ owner_type: "draft" });
    expect(harness.attachments.clearOwner).toHaveBeenCalled();
  });

  it("新建/放弃草稿：有待核对发送不清理 owner；无 pending 才 cleanupOwner", async () => {
    const harness = installBridge();
    mountChat();
    harness.chat.pendingDispatches.mockResolvedValue({
      status: 200,
      body: { dispatches: [{ client_message_id: "c-1", status: "dispatching" }] },
    });
    let ok = true;
    await act(async () => { ok = await chat().resetToDraft(); });
    expect(ok).toBe(false);
    expect(harness.attachments.cleanupOwner).not.toHaveBeenCalled();
    harness.chat.pendingDispatches.mockResolvedValue({ status: 200, body: { dispatches: [] } });
    await act(async () => { ok = await chat().resetToDraft(); });
    expect(ok).toBe(true);
    expect(harness.attachments.cleanupOwner).toHaveBeenCalled();
  });

  it("ChatWorkspace 单实例：唯一 relay 订阅（一个 Provider/单活动槽，P1-1）", () => {
    const harness = installBridge();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/chat"]}>
          <Routes>
            <Route path="/chat" element={<ChatWorkspace />} />
            <Route path="/chat/:sessionId/:agentId" element={<ChatWorkspace />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(harness.chat.onStream).toHaveBeenCalledTimes(1); // 一个 hook 实例＝唯一持久订阅
  });

  it("外部切换关闭旧会话 relay（P1-2）", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness); // sess-1 已挂 relay
    harness.chat.close.mockClear();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "sess-1" }));
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-2", after: "cursor-2" }),
    );
  });

  it("放弃草稿关闭已挂会话 relay（P1-2）", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness); // sess-1 已挂 relay
    harness.chat.pendingDispatches.mockResolvedValue({ status: 200, body: { dispatches: [] } });
    harness.chat.close.mockClear();
    await act(async () => { await chat().resetToDraft(); });
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "sess-1" }));
    expect(chat().activeSession).toBeNull();
    expect(chat().messages).toHaveLength(0);
  });

  // —— 编辑锁内快照不落地（2026-12-05 整改：editing 视图不含 messages，落地即清空会话）——

  const EDITING_SNAPSHOT = {
    status: 200,
    body: {
      session_id: "sess-2", agent_id: "agent-2", editing: true,
      active_edit: { client_message_id: "cm-1", target_message_id: "u-1", status: "dispatching" },
    },
  };

  it("切入编辑锁内会话：快照不落地、不挂 relay，恢复重读收口后落地", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(EDITING_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(harness.chat.open).not.toHaveBeenCalled();
    expect(chat().messages).toHaveLength(0); // 切换本身清空；编辑中快照不落地
    expect(chat().editRecovery).toMatchObject({ active: true, status: null });

    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    await act(async () => { await vi.advanceTimersByTimeAsync(EDIT_POLL_INTERVAL_MS); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(["u-1", "a-1"]);
    expect(harness.chat.open).toHaveBeenCalled();
    expect(chat().editRecovery).toBeNull();
  });

  it("编辑锁内 stop：当前视图保持、不挂 relay、进入恢复态", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    const before = chat().messages.map((info) => info.message.message_id);
    harness.chat.snapshot.mockResolvedValue({
      ...EDITING_SNAPSHOT, body: { ...EDITING_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1" },
    });
    const openCalls = harness.chat.open.mock.calls.length;
    await act(async () => { await chat().stop(); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(before);
    expect(harness.chat.open.mock.calls.length).toBe(openCalls);
    expect(chat().editRecovery).toMatchObject({ active: true });
  });

  it("编辑锁内重连：当前视图保持、不挂 relay、进入恢复态", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    const before = chat().messages.map((info) => info.message.message_id);
    expect(before).toEqual(["u-1", "a-1"]);
    harness.chat.snapshot.mockResolvedValue(EDITING_SNAPSHOT);
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    const openCalls = harness.chat.open.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.snapshot).toHaveBeenCalledTimes(2);
    expect(harness.chat.open.mock.calls.length).toBe(openCalls);
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(before);
    expect(chat().editRecovery).toMatchObject({ active: true });
  });
});
