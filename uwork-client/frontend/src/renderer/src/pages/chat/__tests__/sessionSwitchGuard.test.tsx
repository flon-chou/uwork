// 修复域 B2 红测：在途 IPC 返回后的会话复核守卫（useActiveChat 提交前复核）。
// 复现序列：会话 A 的编辑/停止/重连 IPC 在途 → switchTo(B) 完成 → A 的 IPC 返回：
// 未修复时 snapshotApply 把 store 换成 A 的消息、attachRelay 把 generationRef 改回 A
// （B 路由下显示 A 的消息；B 的事件被代际门丢弃，REQUEST_COMPLETE 永不合成）；
// 卸载后在途 switchTo 收尾仍会 chat:open 且无人关闭。

import { act, render, waitFor } from "@testing-library/react";
import type { RenderResult } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEnvelope } from "../../../../../shared/chat-events";
import { authStore } from "../../../authStore";
import { useActiveChat } from "../useActiveChat";
import type { UseActiveChatApi } from "../useActiveChat";

// —— 桥桩（同 activeChat.test.tsx 形制；snapshot/open 按会话分流）——
interface GuardHarness {
  chat: Record<string, ReturnType<typeof vi.fn>>;
  emit: (envelope: StreamEnvelope) => void;
}

function installBridge(): GuardHarness {
  const listeners = new Set<(envelope: StreamEnvelope) => void>();
  const chat = {
    send: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    snapshot: vi.fn().mockResolvedValue({ status: 404, body: { detail: "no session" } }),
    open: vi.fn().mockResolvedValue({ ok: true, stream_id: "st" }),
    attachReady: vi.fn().mockResolvedValue({ ok: true, count: 0 }),
    close: vi.fn().mockResolvedValue({ ok: true }),
    interrupt: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    pendingDispatches: vi.fn().mockResolvedValue({ status: 200, body: { dispatches: [] } }),
    getDispatch: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    resume: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    editAndResend: vi.fn().mockResolvedValue({ status: 200, body: { status: "accepted" } }),
    onStream: vi.fn((listener: (envelope: StreamEnvelope) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  vi.stubGlobal("uwork", {
    chat,
    attachments: {
      clearOwner: vi.fn().mockResolvedValue({ status: 200, body: { ok: true } }),
      cleanupOwner: vi.fn().mockResolvedValue({ status: 200, body: {} }),
    },
  });
  return { chat, emit: (envelope) => { listeners.forEach((listener) => listener(envelope)); } };
}

/** 会话快照（消息 id 列表驱动；lifecycle 可指定以开启/关闭 stop 的既有终态短路）。 */
function snapshotFor(
  sessionId: string, agentId: string, cursor: string, ids: string[], lifecycle = "completed",
) {
  return {
    status: 200,
    body: {
      session_id: sessionId, agent_id: agentId, editing: false, active_edit: null,
      lifecycle, event_cursor: cursor,
      messages: ids.map((id, index) => ({
        message_id: id,
        role: index % 2 === 0 ? "user" : "assistant",
        blocks: [{ type: "text", id: `b-${id}`, markdown: `msg-${id}`, stream_state: "done" }],
      })),
    },
  };
}

function envelopeOf(
  sessionId: string, streamId: string, seq: number, event: StreamEnvelope["event"],
): StreamEnvelope {
  return { stream_id: streamId, seq, event_id: `e-${seq}`, session_id: sessionId, event };
}

// —— 渲染挂具（同 activeChat.test.tsx；路由参数层之上消费 hook）——
let latestChat: UseActiveChatApi | null = null;

function Harness(): null {
  latestChat = useActiveChat();
  return null;
}

function renderChat(): RenderResult {
  return render(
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

/** open 桩中面向某会话的调用次数（陈旧收尾不得为旧会话重开 relay）。 */
function openCallsFor(harness: GuardHarness, sessionId: string): number {
  return harness.chat.open.mock.calls.filter(
    (call) => (call[0] as { session_id: string }).session_id === sessionId,
  ).length;
}

const MSG_IDS_A = ["ua-1", "aa-1"];
const MSG_IDS_B = ["ub-1", "ab-1"];

beforeEach(() => {
  authStore.set({ accountId: "account-a", email: "a@example.com" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  authStore.set(null);
});

describe("在途 IPC 返回后的会话复核守卫（修复域 B2）", () => {
  it("编辑在途切换：A 的 editAndResend 返回 accepted 后不覆盖 B 的 store、不为 A 重挂 relay", async () => {
    const harness = installBridge();
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A);
    const snapB = snapshotFor("s-b", "agent-b", "cursor-b", MSG_IDS_B);
    harness.chat.snapshot.mockImplementation((sessionId: string) =>
      Promise.resolve(sessionId === "s-a" ? snapA : snapB));
    harness.chat.open.mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` }));
    renderChat();
    await act(async () => { await chat().switchTo("s-a", "agent-a"); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_A);
    const openCallsForABefore = openCallsFor(harness, "s-a");

    // A 的编辑重发 IPC 挂起（accepted 在切走后才返回）
    let resolveEdit: ((value: unknown) => void) | null = null;
    harness.chat.editAndResend.mockImplementation(
      () => new Promise((resolve) => { resolveEdit = resolve; }),
    );
    void chat().editAndResend({
      sessionId: "s-a", targetMessageId: "ua-1", text: "改写", modelId: "m-a", attachmentIds: [],
    });
    await waitFor(() => expect(harness.chat.editAndResend).toHaveBeenCalledTimes(1));

    // 切到 B：store 已是 B 快照
    await act(async () => { await chat().switchTo("s-b", "agent-b"); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
    expect(chat().activeSession).toMatchObject({ session_id: "s-b" });

    // A 的 IPC 返回 accepted：陈旧收尾不得落地 A 快照、不得为 A 重开 relay
    await act(async () => {
      (resolveEdit as ((value: unknown) => void) | null)?.({
        status: 200, body: { status: "accepted" },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
    expect(openCallsFor(harness, "s-a")).toBe(openCallsForABefore);
    expect(chat().activeSession).toMatchObject({ session_id: "s-b" });
  });

  it("stop 在途切换：A 的 interrupt 返回后不覆盖 B 的 store、不为 A 重挂 relay、stoppingRef 复位", async () => {
    const harness = installBridge();
    // A/B 快照 lifecycle=running：既有终态短路口不开，确保进入真实 stop 路径
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A, "running");
    const snapB = snapshotFor("s-b", "agent-b", "cursor-b", MSG_IDS_B, "running");
    harness.chat.snapshot.mockImplementation((sessionId: string) =>
      Promise.resolve(sessionId === "s-a" ? snapA : snapB));
    harness.chat.open.mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` }));
    renderChat();
    await act(async () => { await chat().switchTo("s-a", "agent-a"); });
    const openCallsForABefore = openCallsFor(harness, "s-a");

    // interrupt 挂起 → stop 在途
    let resolveInterrupt: ((value: unknown) => void) | null = null;
    harness.chat.interrupt.mockImplementation(
      () => new Promise((resolve) => { resolveInterrupt = resolve; }),
    );
    const stopPromise = chat().stop();
    await waitFor(() => expect(harness.chat.interrupt).toHaveBeenCalledTimes(1));
    expect(harness.chat.interrupt).toHaveBeenCalledWith("s-a", "agent-a");

    // 切到 B
    await act(async () => { await chat().switchTo("s-b", "agent-b"); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);

    // A 的 interrupt 返回：stop 余下收尾不得落地 A
    await act(async () => {
      (resolveInterrupt as ((value: unknown) => void) | null)?.({ status: 200, body: {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await stopPromise;
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
    expect(openCallsFor(harness, "s-a")).toBe(openCallsForABefore);

    // stoppingRef 已复位：可再次 stop（B lifecycle=running 非终局），interrupt 打到 s-b
    harness.chat.interrupt.mockResolvedValue({ status: 200, body: {} }); // 恢复桩：不再挂起
    await act(async () => { await chat().stop(); });
    expect(harness.chat.interrupt).toHaveBeenCalledWith("s-b", "agent-b");
  });

  it("runReconnect 在途切换：A 的对账快照返回后不为 A 重挂 relay", async () => {
    vi.useFakeTimers();
    const harness = installBridge();
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A);
    const snapB = snapshotFor("s-b", "agent-b", "cursor-b", MSG_IDS_B);
    let hangSnapshotA = false;
    let resolveSnapA: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementation((sessionId: string) => {
      if (sessionId === "s-a" && hangSnapshotA) {
        return new Promise((resolve) => { resolveSnapA = resolve; });
      }
      return Promise.resolve(sessionId === "s-a" ? snapA : snapB);
    });
    harness.chat.open.mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` }));
    renderChat();
    await act(async () => { await chat().switchTo("s-a", "agent-a"); });
    expect(harness.chat.open).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: "s-a", agent_id: "agent-a", after: null }),
    );
    const openCallsForABefore = openCallsFor(harness, "s-a");

    // A 断线 → 1s 退避后 runReconnect（对账快照挂起）
    act(() => {
      harness.emit(envelopeOf("s-a", "st-s-a", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("reconnecting");
    hangSnapshotA = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(harness.chat.snapshot).toHaveBeenCalledWith("s-a"); // 对账快照已发起（挂起）

    // 切到 B
    await act(async () => { await chat().switchTo("s-b", "agent-b"); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
    expect(chat().transport).toBe("connected");

    // A 的对账快照返回：陈旧收尾不得落地 A 快照、不得为 A 重开 relay
    await act(async () => {
      (resolveSnapA as ((value: unknown) => void) | null)?.(snapA);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(openCallsFor(harness, "s-a")).toBe(openCallsForABefore);
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
  });

  it("卸载后 switchTo 在途收尾：不为已卸载实例调 chat:open", async () => {
    const harness = installBridge();
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A);
    let resolveSnap: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementation(
      () => new Promise((resolve) => { resolveSnap = resolve; }),
    );
    const view = renderChat();
    void chat().switchTo("s-a", "agent-a");
    await waitFor(() => expect(harness.chat.snapshot).toHaveBeenCalledTimes(1)); // 挂起在 snapshotApply
    view.unmount(); // 卸载：epoch 递增使在途回调作废

    // 快照返回：陈旧收尾不得再 chat:open（无人能关闭该流）
    await act(async () => {
      (resolveSnap as ((value: unknown) => void) | null)?.(snapA);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(harness.chat.open).not.toHaveBeenCalled();
  });
});

// 独立复核补充（审核修复轮 P2-2／P2-8）：两处 await 之后仍缺复核的窗口。
describe("会话复核守卫补充（独立复核 P2-2/P2-8）", () => {
  it("编辑确认的 close 在途切换：陈旧续体不置空 B 的代际、不把编辑横幅挂到 B、不再发编辑 IPC", async () => {
    const harness = installBridge();
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A);
    const snapB = snapshotFor("s-b", "agent-b", "cursor-b", MSG_IDS_B);
    harness.chat.snapshot.mockImplementation((sessionId: string) =>
      Promise.resolve(sessionId === "s-a" ? snapA : snapB));
    harness.chat.open.mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` }));
    renderChat();
    await act(async () => { await chat().switchTo("s-a", "agent-a"); });

    // 编辑确认先关 relay：该 close 挂起（一次 IPC 往返窗口）
    let resolveClose: ((value: unknown) => void) | null = null;
    harness.chat.close.mockImplementationOnce(
      () => new Promise((resolve) => { resolveClose = resolve; }),
    );
    const editPromise = chat().editAndResend({
      sessionId: "s-a", targetMessageId: "ua-1", text: "改写", modelId: "m-a", attachmentIds: [],
    });
    await waitFor(() => expect(harness.chat.close).toHaveBeenCalledTimes(1));

    // 切到 B（switchTo 自身的 close 立即返回）
    await act(async () => { await chat().switchTo("s-b", "agent-b"); });
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(MSG_IDS_B);
    expect(chat().editRecovery).toBeNull();

    // A 的 close 返回：陈旧续体不得置空 B 的代际、不得把编辑横幅挂到 B、不得再发编辑 IPC
    await act(async () => {
      (resolveClose as ((value: unknown) => void) | null)?.({ ok: true });
      await editPromise;
    });
    expect(chat().editRecovery).toBeNull();
    expect(harness.chat.editAndResend).not.toHaveBeenCalled();
    // B 的代际仍有效：B 流上的 TRANSPORT_ERROR 仍能被归并
    act(() => {
      harness.emit(envelopeOf("s-b", "st-s-b", 1, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    });
    expect(chat().transport).toBe("reconnecting");
  });

  it("switchTo 重入：B 的快照在途时切到 C，B 的陈旧收尾不覆盖 C 的 transport、不为 B 重挂 relay", async () => {
    const harness = installBridge();
    const snapA = snapshotFor("s-a", "agent-a", "cursor-a", MSG_IDS_A);
    const snapB = snapshotFor("s-b", "agent-b", "cursor-b", MSG_IDS_B);
    const msgIdsC = ["uc-1", "ac-1"];
    const snapC = snapshotFor("s-c", "agent-c", "cursor-c", msgIdsC);
    let resolveSnapB: ((value: unknown) => void) | null = null;
    harness.chat.snapshot.mockImplementation((sessionId: string) => {
      if (sessionId === "s-b") return new Promise((resolve) => { resolveSnapB = resolve; });
      return Promise.resolve(sessionId === "s-a" ? snapA : snapC);
    });
    harness.chat.open.mockImplementation(({ session_id }: { session_id: string }) =>
      Promise.resolve({ ok: true, stream_id: `st-${session_id}` }));
    renderChat();
    await act(async () => { await chat().switchTo("s-a", "agent-a"); });

    // 切到 B（快照挂起）→ 再切到 C（完成）
    void chat().switchTo("s-b", "agent-b");
    await waitFor(() => expect(resolveSnapB).not.toBeNull());
    await act(async () => { await chat().switchTo("s-c", "agent-c"); });
    expect(chat().activeSession).toMatchObject({ session_id: "s-c" });
    expect(chat().transport).toBe("connected");

    // B 的快照返回：陈旧收尾不得把 transport 改成 offline、不得为 B 重开 relay
    await act(async () => {
      (resolveSnapB as ((value: unknown) => void) | null)?.(snapB);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(chat().transport).toBe("connected");
    expect(openCallsFor(harness, "s-b")).toBe(0);
    expect(chat().messages.map((info) => info.message.message_id)).toEqual(msgIdsC);
  });
});
