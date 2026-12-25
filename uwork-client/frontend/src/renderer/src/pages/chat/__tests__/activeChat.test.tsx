// Task 11 红测：单活动槽、草稿迁移、外部切换屏障、重连退避、停止一次收口、切账号 clear
// （计划 Step 5/6 形状；chat.ts relay 接线的等价行为路径在 renderer 侧覆盖）。

import { act, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../../shared/chat-events";
import { authStore } from "../../../authStore";
import ChatWorkspace from "../ChatWorkspace";
import { EDIT_POLL_INTERVAL_MS, useActiveChat , mergeSnapshotMessages } from "../useActiveChat";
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
    getDispatch: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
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

// —— 渲染挂具（路由参数层之上消费 hook；记录导航结果与提交次数）——
let latestChat: UseActiveChatApi | null = null;
let latestPath = "";
let renderCount = 0;

function Harness(): null {
  const chat = useActiveChat();
  const location = useLocation();
  latestChat = chat;
  latestPath = location.pathname;
  renderCount += 1;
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
  renderCount = 0;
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

  it("受理后 5 秒未开轮显示排队，dispatch_started 转思考，内容到达清空", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    let cmid = "";
    harness.chat.send.mockImplementation((input: { client_message_id: string }) => {
      cmid = input.client_message_id;
      return Promise.resolve({
        status: 200,
        body: { status: "accepted", session_id: "sess-1", agent_id: "agent-1", queue_item_id: "q-1" },
      });
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    act(() => { chat().send({ text: "你好", modelId: "m-1", attachmentIds: [] }); });
    for (let tick = 0; tick < 50 && chat().acceptedSend === null; tick += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(chat().acceptedSend?.cmid).toBe(cmid);
    act(() => { vi.advanceTimersByTime(5000); });
    await act(async () => { await Promise.resolve(); });
    expect(chat().sendStage).toBe("queued");
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 2, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-1" },
      }));
    });
    await act(async () => { await Promise.resolve(); });
    expect(chat().sendStage).toBe("thinking");
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 3, {
        type: "TEXT_BLOCK_START", reply_id: "r-1", block_id: "b-1",
      }));
    });
    expect(chat().sendStage).toBeNull();
    vi.useRealTimers();
  });

  it("受理后 5 秒读取派发，装配失败判定落失败终态", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    let cmid = "";
    harness.chat.send.mockImplementation((input: { client_message_id: string }) => {
      cmid = input.client_message_id;
      return Promise.resolve({
        status: 200,
        body: { status: "accepted", session_id: "sess-1", agent_id: "agent-1", queue_item_id: "q-1" },
      });
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    harness.chat.getDispatch.mockResolvedValue({
      status: 200,
      body: { status: "failed", error_code: "CHAT_DISPATCH_SETUP_FAILED" },
    });
    mountChat();
    act(() => { chat().send({ text: "起不来", modelId: "m-1", attachmentIds: [] }); });
    for (let tick = 0; tick < 50 && chat().acceptedSend === null; tick += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    act(() => { vi.advanceTimersByTime(5000); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const assistant = chat().messages.find(
      (info) => info.message.role === "assistant" && info.message.client_message_id === cmid,
    );
    expect(assistant?.message.lifecycle).toBe("error");
    expect(assistant?.message.terminal).toMatchObject({
      finished_reason: "error", stop_reason: "CHAT_DISPATCH_SETUP_FAILED",
    });
    expect(chat().sendStage).toBeNull();
    vi.useRealTimers();
  });

  it("受理后 5 秒读取派发，孤儿判定落失败终态", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    let cmid = "";
    harness.chat.send.mockImplementation((input: { client_message_id: string }) => {
      cmid = input.client_message_id;
      return Promise.resolve({
        status: 200,
        body: { status: "accepted", session_id: "sess-1", agent_id: "agent-1", queue_item_id: "q-1" },
      });
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    harness.chat.getDispatch.mockResolvedValue({
      status: 200,
      body: { status: "failed", error_code: "CHAT_DISPATCH_ORPHANED" },
    });
    mountChat();
    act(() => { chat().send({ text: "会丢失", modelId: "m-1", attachmentIds: [] }); });
    for (let tick = 0; tick < 50 && chat().acceptedSend === null; tick += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    act(() => { vi.advanceTimersByTime(5000); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const assistant = chat().messages.find(
      (info) => info.message.role === "assistant" && info.message.client_message_id === cmid,
    );
    expect(assistant?.message.lifecycle).toBe("error");
    expect(assistant?.message.terminal).toMatchObject({
      finished_reason: "error", stop_reason: "CHAT_DISPATCH_ORPHANED",
    });
    expect(chat().sendStage).toBeNull();
    vi.useRealTimers();
  });

  it("发送幂等冲突保留内核错误码落失败终态", async () => {
    const harness = installBridge();
    harness.chat.send.mockResolvedValue({
      status: 409,
      body: { detail: { code: "CHAT_DISPATCH_CONFLICT", message: "载荷冲突" } },
    });
    mountChat();
    act(() => { chat().send({ text: "冲突", modelId: "m-1", attachmentIds: [] }); });
    await waitFor(() => {
      const assistant = chat().messages.find((info) => info.message.role === "assistant");
      expect(assistant?.message.lifecycle).toBe("error");
      expect(assistant?.message.terminal).toMatchObject({
        finished_reason: "error", stop_reason: "CHAT_DISPATCH_CONFLICT",
      });
    });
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
      expect.objectContaining({ session_id: "sess-2", agent_id: "agent-2", after: null }),
    );
    expect(harness.chat.attachReady).toHaveBeenCalledWith("st-2");
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(["u-1", "a-1"]);
    expect(chat().activeSession).toMatchObject({ session_id: "sess-2" });
    expect(chat().transport).toBe("connected");
  });

  it("重连新 relay 代际先清空待决子 Agent 卡，再按官方重放补齐仍挂起项", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    const permissionEvent: StreamEnvelope["event"] = {
      type: "CUSTOM:chat_permission_request", reply_id: "r-worker",
      tool_call_id: "w-tc", permission_request_id: "w-pr", title: "写入文件",
      summary: "写入文件（已脱敏）", risk: "写入本地文件", scope: "当前会话工作区",
      request_digest: "w-digest", state: "pending",
      subagent: { session_id: "s-worker", agent_id: "a-worker", agent_name: "汇总员" },
    };
    act(() => { harness.emit(envelope("sess-2", "st-1", 1, permissionEvent)); });
    expect(chat().subagentHitl.permissions).toHaveLength(1);

    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 2, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(chat().transport).toBe("connected");
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-2");
    // 新代际无官方重放：已解决的旧待决卡不得滞留
    expect(chat().subagentHitl.permissions).toHaveLength(0);
    expect(chat().subagentHitl.asks).toHaveLength(0);
    // 官方重放仍挂起投影：新代际接收后重新出现
    act(() => { harness.emit(envelope("sess-2", "st-2", 1, permissionEvent)); });
    expect(chat().subagentHitl.permissions).toHaveLength(1);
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
    expect(chat().transport).toBe("reconnecting"); // 自动重连尝试中
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.snapshot).toHaveBeenCalledTimes(2); // 重连前对账
    expect(harness.chat.open).toHaveBeenCalledTimes(2);
    expect(chat().transport).toBe("reconnecting"); // 第 1 次重连失败：继续退避重连
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); // 退避升级 2s
    expect(harness.chat.open).toHaveBeenCalledTimes(3);
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-2");
    expect(chat().transport).toBe("connected");
    // 新一轮断线：重连成功后退避复位，1s 重连
    act(() => {
      harness.emit(envelope("sess-2", "st-2", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("reconnecting");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.open).toHaveBeenCalledTimes(4);
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-3");
    expect(chat().transport).toBe("connected");
  });

  it("建立期断线先于代际写入：按当前焦点会话调度，成功 attach 后撤销", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    let resolveOpen!: (value: unknown) => void;
    harness.chat.open.mockImplementation(() => new Promise((resolve) => { resolveOpen = resolve; }));
    mountChat();
    let switchPromise!: Promise<void>;
    act(() => { switchPromise = chat().switchTo("sess-2", "agent-2"); });
    for (let i = 0; i < 20 && harness.chat.open.mock.calls.length === 0; i += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(harness.chat.open).toHaveBeenCalled();

    act(() => {
      harness.emit(envelope("sess-2", "st-pending", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("reconnecting");

    await act(async () => {
      resolveOpen({ ok: true, stream_id: "st-1" });
      await switchPromise;
    });
    expect(chat().transport).toBe("connected");
    harness.chat.open.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(harness.chat.open).not.toHaveBeenCalled(); // attach 成功撤销建立期重连
  });

  it("离线后同会话 switchTo 走正常续订：无活跃订阅不早退、不清空视图", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    const before = chat().messages;

    harness.chat.open.mockResolvedValue({ ok: false });
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    for (const delay of [1000, 2000, 5000, 30000, 30000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    expect(chat().transport).toBe("offline");
    expect(harness.chat.open).toHaveBeenCalledTimes(6); // 初始 1＋自动 5

    harness.chat.snapshot.mockClear();
    harness.chat.open.mockClear();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-9" });
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(harness.chat.snapshot).toHaveBeenCalledWith("sess-2");
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-2" }),
    );
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-9");
    expect(chat().messages).toEqual(before); // 同会话不清空视图
    expect(chat().transport).toBe("connected");
  });

  it("同会话重复 switchTo 幂等：不重建订阅、不清空视图", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    const before = chat().messages;
    harness.chat.snapshot.mockClear();
    harness.chat.open.mockClear();
    harness.chat.close.mockClear();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(harness.chat.snapshot).not.toHaveBeenCalled();
    expect(harness.chat.open).not.toHaveBeenCalled();
    expect(harness.chat.close).not.toHaveBeenCalled();
    expect(chat().messages).toEqual(before);
  });

  it("切账号复位定时器与退避：旧会话的自动重连不再触发", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    harness.chat.open.mockResolvedValue({ ok: false });
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    harness.chat.snapshot.mockClear();
    harness.chat.open.mockClear();
    act(() => { authStore.set({ accountId: "account-b", email: "b@example.com" }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(harness.chat.snapshot).not.toHaveBeenCalled();
    expect(harness.chat.open).not.toHaveBeenCalled();
    expect(chat().messages).toHaveLength(0);
  });

  it("草稿迁移按三分支续订：进行中轮用本轮起点游标", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        session_id: "sess-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle: "running", event_cursor: "c9", round_start_cursor: "c5",
        last_known_cursor: null,
        current_round: { reply_id: "r-1", state: "running", worked_ms: 0, segment_started_at: null },
        messages: [],
      },
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await sendAccepted(harness);
    await waitFor(() => expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-1", after: "c5" }),
    ));
    // 快照 current_round 进入轮记录 store（计时单一来源）。
    expect(chat().monitors).toEqual(expect.arrayContaining([
      expect.objectContaining({ reply_id: "r-1", worked_ms: 0, segment_started_at: null }),
    ]));
  });

  it("切回按三分支续订：跨轮用本轮起点游标，不用快照最新游标", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        session_id: "sess-2", agent_id: "agent-2", editing: false, active_edit: null,
        lifecycle: "running", event_cursor: "c9", round_start_cursor: "c5",
        last_known_cursor: "c1",
        current_round: { reply_id: "r-2", state: "running", worked_ms: 0, segment_started_at: null },
        messages: [],
      },
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-2", after: "c5" }),
    );
    expect(harness.chat.open).not.toHaveBeenCalledWith(
      expect.objectContaining({ after: "c9" }),
    );
  });

  it("自动重连上限 5 次：用尽后离线停止自动重连，手动重连成功恢复", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(chat().transport).toBe("connected");

    harness.chat.open.mockResolvedValue({ ok: false }); // 5 次自动重连全部失败
    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    for (const delay of [1000, 2000, 5000, 30000, 30000]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    expect(chat().transport).toBe("offline");
    expect(harness.chat.open).toHaveBeenCalledTimes(6); // 初始 1 次＋自动重连 5 次
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(harness.chat.open).toHaveBeenCalledTimes(6); // 已停止自动重连

    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-9" });
    await act(async () => { await chat().reconnectNow(); });
    expect(chat().transport).toBe("connected");
    expect(harness.chat.attachReady).toHaveBeenLastCalledWith("st-9");
  });

  it("代际作废：清定时器与退避，不重连、不对账、不清视图、不显示断线", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue(SESSION_SNAPSHOT);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    const before = chat().messages;
    harness.chat.snapshot.mockClear();
    harness.chat.open.mockClear();

    act(() => {
      harness.emit(envelope("sess-2", "st-1", 1, {
        type: "CHAT_STREAM_SUPERSEDED",
        value: { session_id: "sess-2", stream_id: "st-1", generation: 1, reason: "replaced" },
      }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(harness.chat.snapshot).not.toHaveBeenCalled();
    expect(harness.chat.open).not.toHaveBeenCalled();
    expect(chat().messages).toEqual(before);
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
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ session_id: "sess-1", stream_id: "st-1" }));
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
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ session_id: "sess-1", stream_id: "st-1" }));
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "sess-2", after: null }),
    );
  });

  it("放弃草稿关闭已挂会话 relay（P1-2）", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness); // sess-1 已挂 relay
    harness.chat.pendingDispatches.mockResolvedValue({ status: 200, body: { dispatches: [] } });
    harness.chat.close.mockClear();
    await act(async () => { await chat().resetToDraft(); });
    expect(harness.chat.close).toHaveBeenCalledWith(expect.objectContaining({ session_id: "sess-1", stream_id: "st-1" }));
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

describe("W7 快照滞后不回退 reply 级终态", () => {
  const message = (lifecycle: string, terminal?: { finished_reason: string; stop_reason?: string }) => ({
    schema_version: 1 as const, message_id: "a-1", reply_id: "a-1", role: "assistant" as const,
    lifecycle, blocks: [], transport: "connected" as const,
    ...(terminal !== undefined ? { terminal } : {}),
  });

  it("已落定的失败终态不被旧 snapshot 的进行中 lifecycle 回退", () => {
    const previous = [{
      id: "a-1", status: "error" as const,
      message: message("error", { finished_reason: "error", stop_reason: "UPSTREAM" }),
    }];
    const stale = [{ id: "a-1", status: "updating" as const, message: message("running") }];
    const merged = mergeSnapshotMessages(previous, stale);
    expect(merged[0]?.message.lifecycle).toBe("error");
    expect(merged[0]?.message.terminal).toMatchObject({ finished_reason: "error", stop_reason: "UPSTREAM" });
  });

  it("已落定的成功终态不被旧 snapshot 的等待态回退", () => {
    const previous = [{
      id: "a-1", status: "success" as const,
      message: message("completed", { finished_reason: "completed" }),
    }];
    const stale = [{ id: "a-1", status: "updating" as const, message: message("awaiting_external_result") }];
    const merged = mergeSnapshotMessages(previous, stale);
    expect(merged[0]?.message.lifecycle).toBe("completed");
  });

  it("官方更权威的终态仍可覆盖（终态→终态不拦截）", () => {
    const previous = [{
      id: "a-1", status: "success" as const,
      message: message("completed", { finished_reason: "completed" }),
    }];
    const official = [{
      id: "a-1", status: "error" as const,
      message: message("error", { finished_reason: "error", stop_reason: "UPSTREAM" }),
    }];
    const merged = mergeSnapshotMessages(previous, official);
    expect(merged[0]?.message.lifecycle).toBe("error");
  });
});

describe("W3 快照滞后不回退已答", () => {
  it("旧 snapshot 的 pending ask 不覆盖已收口 answered", () => {
    const ask = (state: "pending" | "answered") => ({
      type: "ask" as const, id: "t9", tool_call_id: "t9",
      questions: [{ question: "选哪个方案？", header: "方案", context: null,
        options: [{ label: "A", description: "方案A" }], multi_select: false }],
      state,
      ...(state === "answered" ? { answers: [{ question: "选哪个方案？", selected: ["A"], other: null }] } : {}),
    });
    const previous = [{
      id: "a-1",
      status: "success" as const,
      message: {
        schema_version: 1 as const, message_id: "a-1", reply_id: "a-1", role: "assistant" as const,
        lifecycle: "completed" as const, blocks: [ask("answered")], transport: "connected" as const,
      },
    }];
    const stale = [{
      id: "a-1",
      status: "success" as const,
      message: {
        schema_version: 1 as const, message_id: "a-1", reply_id: "a-1", role: "assistant" as const,
        lifecycle: "awaiting_external_result" as const, blocks: [ask("pending")], transport: "connected" as const,
      },
    }];
    const merged = mergeSnapshotMessages(previous, stale);
    expect(merged[0]?.message.blocks[0]).toMatchObject({
      type: "ask", state: "answered",
      answers: [{ question: "选哪个方案？", selected: ["A"], other: null }],
    });
  });
});

describe("useActiveChat 工具结果增量合并提交", () => {
  it("多帧增量合并为一次提交；后续事件先结算挂起增量", async () => {
    const harness = installBridge();
    mountChat();
    const cmid = await sendAccepted(harness);
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-1" },
      }));
      harness.emit(envelope("sess-1", "st-1", 2, {
        type: "TOOL_CALL_START", reply_id: "r-1", tool_call_id: "t1", tool_call_name: "Read",
      }));
    });
    const toolText = (): string | undefined => {
      const block = chat().messages.at(-1)?.message.blocks.find((item) => item.type === "tool");
      return (block as { result_text?: string } | undefined)?.result_text;
    };
    vi.useFakeTimers();
    try {
      const before = renderCount;
      for (let index = 0; index < 5; index += 1) {
        act(() => {
          harness.emit(envelope("sess-1", "st-1", 10 + index, {
            type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: `${index}`,
          }));
        });
      }
      expect(renderCount).toBe(before); // 增量帧不逐帧提交
      expect(toolText()).toBeUndefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(renderCount).toBe(before + 1); // 一帧一次提交
      expect(toolText()).toBe("01234");
      act(() => {
        harness.emit(envelope("sess-1", "st-1", 20, {
          type: "CUSTOM:chat_tool_result_delta", reply_id: "r-1", tool_call_id: "t1", delta: "5",
        }));
        harness.emit(envelope("sess-1", "st-1", 21, {
          type: "CUSTOM:chat_tool_result_summary", reply_id: "r-1", tool_call_id: "t1",
          state: "success", summary: "工具执行成功", result_text: "012345",
        }));
      });
      expect(toolText()).toBe("012345"); // 结算事件先冲掉挂起增量再归并
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("US-CLI-101 执行清单会话级状态", () => {
  const items = (state = "in_progress") => [{
    id: "t1", subject: "整理附件", state, blocks: [], blocked_by: [],
  }];

  it("relay 代际门内消费清单事件：旧代际/旧会话迟到帧不串，不污染消息归并", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    const before = chat().messages.length;
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
        tasks: items("in_progress"),
      }));
    });
    expect(chat().checklist).toEqual(items("in_progress"));
    expect(chat().messages).toHaveLength(before);

    // 旧 stream 迟到帧与其他会话帧都被代际门丢弃
    act(() => {
      harness.emit(envelope("sess-1", "st-old", 2, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: [],
      }));
      harness.emit(envelope("sess-2", "st-1", 3, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: [],
      }));
    });
    expect(chat().checklist).toEqual(items("in_progress"));

    // 非数组载荷忽略（不清空），合法空数组清空
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 4, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: "bad",
      }));
    });
    expect(chat().checklist).toEqual(items("in_progress"));
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 5, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: [],
      }));
    });
    expect(chat().checklist).toEqual([]);
    expect(chat().messages).toHaveLength(before);
  });

  it("成功非编辑快照覆盖清单；编辑锁内不覆盖；切会话先清旧清单再落新快照", async () => {
    const harness = installBridge();
    const snapA = {
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body, session_id: "sess-a", agent_id: "agent-a",
        checklist: [{ id: "a1", subject: "甲", state: "completed", blocks: [], blocked_by: [] }],
      },
    };
    const snapB = {
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body, session_id: "sess-b", agent_id: "agent-b",
        checklist: [{ id: "b1", subject: "乙", state: "pending", blocks: [], blocked_by: [] }],
      },
    };
    harness.chat.snapshot.mockResolvedValue(snapA);
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-a" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-a", "agent-a"); });
    expect(chat().checklist).toEqual(snapA.body.checklist);

    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        session_id: "sess-a", agent_id: "agent-a", editing: true, active_edit: null,
        checklist: [{ id: "x", subject: "不应落地", state: "completed", blocks: [], blocked_by: [] }],
      },
    });
    await act(async () => { await chat().refreshSnapshot(); });
    expect(chat().checklist).toEqual(snapA.body.checklist);

    let resolveSnapshot: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSnapshot = resolve; }),
    );
    let switching: Promise<void> = Promise.resolve();
    act(() => { switching = chat().switchTo("sess-b", "agent-b"); });
    await waitFor(() => expect(resolveSnapshot).not.toBeNull());
    expect(chat().checklist).toEqual([]);
    await act(async () => {
      (resolveSnapshot as ((value: unknown) => void) | null)?.(snapB);
      await switching;
    });
    expect(chat().checklist).toEqual(snapB.body.checklist);
  });

  it("放弃草稿、删除释放与切账号清空清单", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      ...SESSION_SNAPSHOT,
      body: {
        ...SESSION_SNAPSHOT.body,
        checklist: [{ id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] }],
      },
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(chat().checklist).toHaveLength(1);

    harness.chat.pendingDispatches.mockResolvedValue({ status: 200, body: { dispatches: [] } });
    await act(async () => { expect(await chat().resetToDraft()).toBe(true); });
    expect(chat().checklist).toEqual([]);

    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-2" });
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(chat().checklist).toHaveLength(1);
    await act(async () => { await chat().releaseAfterDelete("sess-2"); });
    expect(chat().checklist).toEqual([]);

    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-3" });
    await act(async () => { await chat().switchTo("sess-2", "agent-2"); });
    expect(chat().checklist).toHaveLength(1);
    act(() => { authStore.set({ accountId: "account-b", email: "b@example.com" }); });
    await waitFor(() => expect(chat().checklist).toEqual([]));
  });

  it("草稿迁移按新会话快照保留清单状态", async () => {
    const harness = installBridge();
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1",
        checklist: [{ id: "n1", subject: "迁移会话任务", state: "in_progress", blocks: [], blocked_by: [] }],
      },
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    mountChat();
    await sendAccepted(harness);
    await waitFor(() => expect(chat().checklist).toEqual([
      { id: "n1", subject: "迁移会话任务", state: "in_progress", blocks: [], blocked_by: [] },
    ]));
  });

  it("请求发起后的合法实时清单更新不被同会话旧快照回退", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
        tasks: items("pending"),
      }));
    });
    expect(chat().checklist).toEqual(items("pending"));

    let resolveSnapshot: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSnapshot = resolve; }),
    );
    let refreshing: Promise<void> = Promise.resolve();
    act(() => { refreshing = chat().refreshSnapshot(); });
    await waitFor(() => expect(resolveSnapshot).not.toBeNull());

    act(() => {
      harness.emit(envelope("sess-1", "st-1", 2, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
        tasks: items("completed"),
      }));
    });
    expect(chat().checklist).toEqual(items("completed"));

    await act(async () => {
      (resolveSnapshot as ((value: unknown) => void) | null)?.({
        status: 200,
        body: {
          ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1",
          checklist: items("pending"),
        },
      });
      await refreshing;
    });
    expect(chat().checklist).toEqual(items("completed"));
  });

  it("合法空实时清单不被旧快照复活；非法事件不阻挡有效快照", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
        tasks: items("in_progress"),
      }));
    });
    expect(chat().checklist).toEqual(items("in_progress"));

    let resolveEmptySnapshot: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementationOnce(
      () => new Promise((resolve) => { resolveEmptySnapshot = resolve; }),
    );
    let refreshingEmpty: Promise<void> = Promise.resolve();
    act(() => { refreshingEmpty = chat().refreshSnapshot(); });
    await waitFor(() => expect(resolveEmptySnapshot).not.toBeNull());
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 2, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: [],
      }));
    });
    expect(chat().checklist).toEqual([]);
    await act(async () => {
      (resolveEmptySnapshot as ((value: unknown) => void) | null)?.({
        status: 200,
        body: {
          ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1",
          checklist: items("in_progress"),
        },
      });
      await refreshingEmpty;
    });
    expect(chat().checklist).toEqual([]);

    let resolveValidSnapshot: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementationOnce(
      () => new Promise((resolve) => { resolveValidSnapshot = resolve; }),
    );
    let refreshingValid: Promise<void> = Promise.resolve();
    act(() => { refreshingValid = chat().refreshSnapshot(); });
    await waitFor(() => expect(resolveValidSnapshot).not.toBeNull());
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 3, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated", tasks: "bad",
      }));
    });
    expect(chat().checklist).toEqual([]);
    await act(async () => {
      (resolveValidSnapshot as ((value: unknown) => void) | null)?.({
        status: 200,
        body: {
          ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1",
          checklist: items("pending"),
        },
      });
      await refreshingValid;
    });
    expect(chat().checklist).toEqual(items("pending"));
  });

  it("实时更新后新发起的快照仍可落地；切会话新快照正常初始化", async () => {
    const harness = installBridge();
    mountChat();
    await sendAccepted(harness);
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_checklist_updated", name: "chat_checklist_updated",
        tasks: items("completed"),
      }));
    });
    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body, session_id: "sess-1", agent_id: "agent-1",
        checklist: items("pending"),
      },
    });
    await act(async () => { await chat().refreshSnapshot(); });
    expect(chat().checklist).toEqual(items("pending"));

    harness.chat.snapshot.mockResolvedValue({
      status: 200,
      body: {
        ...SESSION_SNAPSHOT.body, session_id: "sess-b", agent_id: "agent-b",
        checklist: [{ id: "b1", subject: "乙", state: "pending", blocks: [], blocked_by: [] }],
      },
    });
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-b" });
    await act(async () => { await chat().switchTo("sess-b", "agent-b"); });
    expect(chat().checklist).toEqual([
      { id: "b1", subject: "乙", state: "pending", blocks: [], blocked_by: [] },
    ]);
  });
});

describe("快照合并保留未开轮助手占位（2026-12-25 走查）", () => {
  const userRow = (cmid: string) => ({
    id: `u-${cmid}`, status: "success" as const,
    message: {
      schema_version: 1 as const, message_id: `u-${cmid}`, role: "user" as const,
      lifecycle: "completed", blocks: [], client_message_id: cmid, transport: "connected" as const,
    },
  });
  const placeholderRow = (cmid: string) => ({
    id: `placeholder_${cmid}`, status: "loading" as const,
    message: {
      schema_version: 1 as const, message_id: `placeholder_${cmid}`, role: "assistant" as const,
      lifecycle: "draft", blocks: [], client_message_id: cmid, transport: "connected" as const,
    },
  });
  const officialAssistant = {
    id: "r-1", status: "updating" as const,
    message: {
      schema_version: 1 as const, message_id: "r-1", reply_id: "r-1", role: "assistant" as const,
      lifecycle: "running", blocks: [], transport: "connected" as const,
    },
  };

  it("官方仅落库用户消息时保留本地占位（开轮前空档期不丢活动指示）", () => {
    const merged = mergeSnapshotMessages(
      [userRow("cm-1"), placeholderRow("cm-1")],
      [userRow("cm-1")],
    );
    expect(merged.map((info) => info.message.message_id)).toEqual(["u-cm-1", "placeholder_cm-1"]);
  });

  it("官方同轮助手消息已落库时占位由官方接管", () => {
    const merged = mergeSnapshotMessages(
      [userRow("cm-1"), placeholderRow("cm-1")],
      [userRow("cm-1"), officialAssistant],
    );
    expect(merged.map((info) => info.message.message_id)).toEqual(["u-cm-1", "r-1"]);
  });

  it("多轮官方历史下只保留未落库当轮占位", () => {
    const historyAssistant = {
      id: "r-0", status: "success" as const,
      message: {
        schema_version: 1 as const, message_id: "r-0", reply_id: "r-0", role: "assistant" as const,
        lifecycle: "completed", blocks: [], transport: "connected" as const,
      },
    };
    const merged = mergeSnapshotMessages(
      [userRow("cm-0"), placeholderRow("cm-1")],
      [userRow("cm-0"), historyAssistant, userRow("cm-1")],
    );
    expect(merged.map((info) => info.message.message_id))
      .toEqual(["u-cm-0", "r-0", "u-cm-1", "placeholder_cm-1"]);
  });
});

describe("草稿迁移竞态：同目标 switchTo 不 abort 在途发送（2026-12-25 走查）", () => {
  it("迁移挂接在途时 switchTo 幂等早退，占位保留并可由 dispatch_started 回填 reply_id", async () => {
    const harness = installBridge();
    mountChat();
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    let cmid = "";
    harness.chat.send.mockImplementation((input: { client_message_id: string }) => {
      cmid = input.client_message_id;
      return Promise.resolve(accepted("sess-1", "agent-1"));
    });
    let resolveSnapshot: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementation(() => new Promise((resolve) => {
      resolveSnapshot = resolve;
    }));
    act(() => { chat().send({ text: "你好", modelId: "m-1", attachmentIds: [] }); });
    await waitFor(() => expect(resolveSnapshot).not.toBeNull());
    // 路由 effect 渲染可能早于会话态提交：以旧 activeSessionId 调用 switchTo（同目标）
    await act(async () => { await chat().switchTo("sess-1", "agent-1"); });
    expect(chat().activeSession).toMatchObject({ session_id: "sess-1", agent_id: "agent-1" });
    // 迁移快照返回官方用户消息（含 cmid）：占位保留、发送仍在途（未被 abort）
    await act(async () => {
      resolveSnapshot?.({
        status: 200,
        body: {
          session_id: "sess-1", agent_id: "agent-1", editing: false, active_edit: null,
          lifecycle: "running", event_cursor: "c-1",
          messages: [{
            message_id: "u-1", role: "user", client_message_id: cmid,
            blocks: [{ type: "text", id: "b-1", markdown: "你好", stream_state: "done" }],
          }],
        },
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(harness.chat.open).toHaveBeenCalled());
    const assistants = chat().messages.filter((info) => info.message.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]?.message.lifecycle).toBe("draft");
    expect(chat().isRequesting).toBe(true);
    // dispatch_started 归并占位回填 reply_id，不建第二气泡
    act(() => {
      harness.emit(envelope("sess-1", "st-1", 1, {
        type: "CUSTOM:chat_dispatch_started",
        value: { client_message_id: cmid, reply_id: "r-1" },
      }));
    });
    const merged = chat().messages.filter((info) => info.message.role === "assistant");
    expect(merged).toHaveLength(1);
    expect(merged[0]?.message.reply_id).toBe("r-1");
  });
});


describe("草稿迁移竞态：过期挂接记录不吞同会话 switchTo（2026-12-25 复审）", () => {
  it("迁移在途期间 stop 推进纪元后，同会话 switchTo 仍能重新切入", async () => {
    const harness = installBridge();
    mountChat();
    harness.chat.open.mockResolvedValue({ ok: true, stream_id: "st-1" });
    harness.chat.send.mockImplementation(() => Promise.resolve(accepted("sess-1", "agent-1")));
    const minimalSnapshot = {
      status: 200,
      body: {
        session_id: "sess-1", agent_id: "agent-1", editing: false, active_edit: null,
        lifecycle: "running", event_cursor: "c-1", messages: [],
      },
    };
    let resolveSnapshot: ((value: unknown) => void) | null = null;
    let snapshotCalls = 0;
    harness.chat.snapshot.mockImplementation(() => {
      snapshotCalls += 1;
      if (snapshotCalls === 1) {
        return new Promise((resolve) => { resolveSnapshot = resolve; });
      }
      return Promise.resolve(minimalSnapshot);
    });
    let resolveInterrupt: ((value: unknown) => void) | null = null;
    harness.chat.interrupt.mockImplementation(() => new Promise((resolve) => {
      resolveInterrupt = resolve;
    }));
    act(() => { chat().send({ text: "你好", modelId: "m-1", attachmentIds: [] }); });
    await waitFor(() => expect(resolveSnapshot).not.toBeNull());
    // 迁移在途（等待快照）期间 stop：纪元推进，挂接记录过期；stop 卡在 interrupt IPC
    let stopPromise: Promise<void> | null = null;
    act(() => { stopPromise = chat().stop(); });
    await waitFor(() => expect(resolveInterrupt).not.toBeNull());
    // 同会话显式再次切入不得被过期挂接记录吞掉
    await act(async () => { await chat().switchTo("sess-1", "agent-1"); });
    expect(chat().activeSession).toMatchObject({ session_id: "sess-1", agent_id: "agent-1" });
    expect(harness.chat.open).toHaveBeenCalled();
    // 收尾：解除中断等待与首次快照，避免悬挂
    await act(async () => {
      resolveInterrupt?.({ status: 200, body: {} });
      resolveSnapshot?.(minimalSnapshot);
      await Promise.resolve();
    });
    if (stopPromise !== null) {
      await act(async () => { await stopPromise; });
    }
  });
});
