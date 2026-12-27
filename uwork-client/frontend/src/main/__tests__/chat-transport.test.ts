// 聊天窗口重设计 Task 10：SSE 代际传输红测/绿测（计划 §12 Step1；设计 §6.3）。
// 覆盖：attach 前缓冲与旧代际拒绝、event_id 稳定哈希、缓冲上限、心跳零事件、
// 非主动断线安全 TRANSPORT_ERROR、主动 abort 静默。
// Task 12 补移交缺口（chat.ts IPC 层直测三分支）：4MiB 字节上限溢出广播、
// consumeStream 主动 abort 静默、非主动断线 TRANSPORT_ERROR 广播。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn(),
  sent: [] as Array<{ channel: string; payload: unknown }>,
  windowId: 7,
  destroyed: false,
  activeAccount: "account-a" as string | null,
  lifecycleListeners: new Set<() => void>(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  BrowserWindow: {
    fromId: (id: number) =>
      id === mocks.windowId && !mocks.destroyed ? fakeWindowRef.current : null,
  },
  shell: { openExternal: vi.fn() },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => mocks.activeAccount,
  supervisor: { request: mocks.request, ticket: () => "ticket" },
  onActiveAccountChange: (listener: () => void) => {
    mocks.lifecycleListeners.add(listener);
    return () => { mocks.lifecycleListeners.delete(listener); };
  },
}));

import { cancelAllChatStreams, registerChatIpc } from "../chat";
import { cancelAllChatSubscriptions, cancelChatSubscriptionsForWindow, chatSubscriptionRegistry } from "../chat-subscriptions";
import {
  computeEventId,
  createAttachBuffer,
  createChatEnvelope,
  parseEventStream,
  payloadDigestOf,
  type StreamEnvelope,
} from "../chat-stream";
import type { StreamEvent } from "../../shared/chat-events";

const fakeWindowRef: { current: { id: number; isDestroyed: () => boolean; webContents: { send: (channel: string, payload: unknown) => void } } | null } = { current: null };

function installWindow(): void {
  mocks.sent = [];
  mocks.destroyed = false;
  fakeWindowRef.current = {
    id: mocks.windowId,
    isDestroyed: () => mocks.destroyed,
    webContents: {
      send: (channel: string, payload: unknown) => { mocks.sent.push({ channel, payload }); },
    },
  };
}

function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function rendererEnvelopes(): StreamEnvelope[] {
  return mocks.sent
    .filter((item) => item.channel === "chat:event")
    .map((item) => item.payload as StreamEnvelope);
}

function sseFrame(event: Record<string, unknown>): string {
  return `event: message\ndata: ${JSON.stringify(event)}\n\n`;
}

/** 受控 SSE 流：逐段推帧，close 收口（consumeStream 端到端直测用）。 */
function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const encoder = new TextEncoder();
  return {
    body,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForRequests(count: number): Promise<void> {
  for (let i = 0; i < 50 && mocks.request.mock.calls.length < count; i += 1) {
    await flushMicrotasks();
  }
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function envelope(streamId: string, seq: number, type: string): StreamEnvelope {
  const event: StreamEvent = { type, reply_id: "r1", block_id: `b${seq}` };
  return createChatEnvelope("sess-1", streamId, seq, event);
}

function streamOf(frames: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(frames);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

async function collect(body: ReadableStream<Uint8Array>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  await parseEventStream(body, { onEvent: (event) => events.push(event) });
  return events;
}

describe("attachBuffer：attach 前缓冲与旧代际拒绝", () => {
  it("buffers events until attach ready and rejects stale generation", () => {
    const attachBuffer = createAttachBuffer();
    attachBuffer.open("stream-new", "sess-1");
    const old = envelope("stream-old", 1, "TEXT_BLOCK_DELTA");
    const current = envelope("stream-new", 1, "TEXT_BLOCK_DELTA");

    expect(attachBuffer.accept(old)).toBe(false);
    expect(attachBuffer.ready("stream-new")).toEqual([]);
    expect(attachBuffer.accept(current)).toBe(false);
    expect(attachBuffer.ready("stream-new")).toEqual([current]);
  });

  it("attach 登记后事件直通，close 丢弃旧代际", () => {
    const attachBuffer = createAttachBuffer();
    attachBuffer.open("stream-1", "sess-1");
    const flushed = attachBuffer.attach("stream-1");
    expect(flushed).toEqual([]);
    expect(attachBuffer.accept(envelope("stream-1", 1, "REPLY_START"))).toBe(true);

    attachBuffer.discard("stream-1");
    expect(attachBuffer.accept(envelope("stream-1", 2, "TEXT_BLOCK_DELTA"))).toBe(false);
  });

  it("缓冲超过 1000 条触发溢出回调（transport error 入口）", () => {
    const overflowed: string[] = [];
    const attachBuffer = createAttachBuffer({
      maxEvents: 4,
      onOverflow: (overflow) => overflowed.push(overflow.streamId),
    });
    attachBuffer.open("stream-1", "sess-1");
    for (let seq = 1; seq <= 5; seq += 1) attachBuffer.accept(envelope("stream-1", seq, "TEXT_BLOCK_DELTA"));
    expect(overflowed).toEqual(["stream-1"]);
    expect(attachBuffer.ready("stream-1").length).toBeLessThanOrEqual(4);
  });
});

describe("StreamEnvelope：事件身份", () => {
  it("event_id 为 canonical JSON SHA-256 且同内容稳定", () => {
    const first = envelope("stream-1", 1, "TEXT_BLOCK_DELTA");
    const second = envelope("stream-1", 1, "TEXT_BLOCK_DELTA");
    expect(first.event_id).toBe(second.event_id);
    expect(first.event_id).toBe(computeEventId(
      "sess-1", "stream-1", 1, "TEXT_BLOCK_DELTA", payloadDigestOf(first.event),
    ));
    expect(first.event_id).toMatch(/^[0-9a-f]{64}$/);
    expect(first.seq).toBe(1);
    expect(first.session_id).toBe("sess-1");
  });

  it("不同代际或序号得到不同 event_id", () => {
    expect(envelope("stream-1", 1, "TEXT_BLOCK_DELTA").event_id)
      .not.toBe(envelope("stream-2", 1, "TEXT_BLOCK_DELTA").event_id);
    expect(envelope("stream-1", 1, "TEXT_BLOCK_DELTA").event_id)
      .not.toBe(envelope("stream-1", 2, "TEXT_BLOCK_DELTA").event_id);
  });
});

describe("parseEventStream：心跳与断线语义", () => {
  it("注释心跳与 [DONE] 不产生事件", async () => {
    const events = await collect(streamOf(
      ": keep-alive\n\n"
      + "event: message\ndata: {\"type\":\"REPLY_END\",\"reply_id\":\"r1\",\"finished_reason\":\"completed\"}\n\n"
      + ": keep-alive\n\n"
      + "data: [DONE]\n\n",
    ));
    expect(events.map((event) => event.type)).toEqual(["REPLY_END"]);
  });

  it("非法 JSON 显式归入传输错误，不静默丢帧", async () => {
    const events = await collect(streamOf("data: {bad}\n\n"));
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("TRANSPORT_ERROR");
  });
});

// —— Task 12 补移交缺口：chat.ts IPC 层三分支直测（T11 报告移交项）——

beforeEach(() => {
  mocks.handlers.clear();
  mocks.request.mockReset();
  mocks.sent = [];
  mocks.destroyed = false;
  mocks.activeAccount = "account-a";
  mocks.lifecycleListeners.clear();
  fakeWindowRef.current = null;
  chatSubscriptionRegistry.reset();
});

/** 模拟鉴权生命周期变化：更新活跃账号并同步通知已注册的只读监听。 */
function switchAccount(account: string | null): void {
  mocks.activeAccount = account;
  for (const listener of [...mocks.lifecycleListeners]) listener();
}

async function waitForCalls(count: number): Promise<void> {
  for (let i = 0; i < 100 && mocks.request.mock.calls.length < count; i += 1) {
    await flushMicrotasks();
  }
}

describe("chat IPC relay：代际、显式取消与意外终止", () => {
  it("chat:open 立即返回代际，上游后台建立；attachReady 后事件直通", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    expect(opened).toMatchObject({ ok: true, stream_id: "1", generation: 1, existing: false });
    await waitForRequests(1); // 上游建立已发起
    await invoke("chat:attachReady", "1");

    stream.push(sseFrame({ type: "REPLY_START", reply_id: "r-1" }));
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({ stream_id: "1", seq: 1, session_id: "sess-1" });
  });

  it("同会话重复 open 幂等：返回既有 stream_id，不新建代际、不重复建立", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const first = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    const second = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    expect(second).toMatchObject({ ok: true, stream_id: first.stream_id, generation: 1, existing: true });
    await waitForRequests(1);
    expect(mocks.request.mock.calls.filter(([url]) => String(url).includes("/stream"))).toHaveLength(1);
  });

  it("显式取消三语义与身份校验：错误代际不动活跃订阅", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);

    expect((await invoke("chat:close", { session_id: "never", stream_id: "1" })).result).toBe("not_loaded");
    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    const streamId = String(opened.stream_id);
    await invoke("chat:attachReady", streamId);

    const wrong = await invoke("chat:close", { session_id: "sess-1", stream_id: "999" });
    expect(wrong.result).toBe("not_subscribed");
    stream.push(sseFrame({ type: "REPLY_START", reply_id: "r-1" }));
    await flushMicrotasks();
    expect(rendererEnvelopes()).toHaveLength(1); // 活跃订阅未被误关

    const closed = await invoke("chat:close", { session_id: "sess-1", stream_id: streamId });
    expect(closed.result).toBe("cancelled");
    const again = await invoke("chat:close", { session_id: "sess-1", stream_id: streamId });
    expect(again.result).toBe("cancelled");
    stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: "late" }));
    await flushMicrotasks();
    expect(rendererEnvelopes()).toHaveLength(1);
  });

  it("建立被放弃：close 先于上游响应，abort 并清理，无 TRANSPORT_ERROR、无残留代际", async () => {
    installWindow();
    let resolveRequest!: (response: Response) => void;
    mocks.request.mockImplementation(() => new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    await waitForRequests(1);
    const closed = await invoke("chat:close", { session_id: "sess-1", stream_id: String(opened.stream_id) });
    expect(closed.result).toBe("cancelled");

    const stream = controlledStream();
    resolveRequest(new Response(stream.body, { status: 200 }));
    await flushMicrotasks();
    expect(rendererEnvelopes()).toHaveLength(0); // 放弃路径静默

    const reopened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    expect(reopened).toMatchObject({ ok: true, stream_id: "2", generation: 2, existing: false });
  });

  it("乱序建立：旧代际响应迟到不激活，只有当前代际可 active", async () => {
    installWindow();
    const pending: Array<(response: Response) => void> = [];
    mocks.request.mockImplementation(() => new Promise<Response>((resolve) => { pending.push(resolve); }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const first = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    await invoke("chat:close", { session_id: "sess-1", stream_id: String(first.stream_id) });
    const second = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    await waitForRequests(2);

    const oldStream = controlledStream();
    pending[0](new Response(oldStream.body, { status: 200 })); // 旧响应迟到
    const newStream = controlledStream();
    pending[1](new Response(newStream.body, { status: 200 }));
    await flushMicrotasks();
    await invoke("chat:attachReady", String(second.stream_id));

    newStream.push(sseFrame({ type: "REPLY_START", reply_id: "r-2" }));
    oldStream.push(sseFrame({ type: "REPLY_START", reply_id: "r-1" }));
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({ stream_id: String(second.stream_id), seq: 1 });
    expect(envelopes[0]?.session_id).toBe("sess-1");
  });

  it("新焦点会话顶替旧会话：旧代际收到 CHAT_STREAM_SUPERSEDED(replaced) 且不再投递", async () => {
    installWindow();
    const streamA = controlledStream();
    const streamB = controlledStream();
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/v1/chat/sess-a/team" || url === "/v1/chat/sess-b/team") {
        return jsonResponse({ team: null });
      }
      if (url.startsWith("/sessions/sess-a/stream")) return new Response(streamA.body, { status: 200 });
      if (url.startsWith("/sessions/sess-b/stream")) return new Response(streamB.body, { status: 200 });
      return jsonResponse({});
    });
    registerChatIpc(() => fakeWindowRef.current as never);

    const first = await invoke("chat:open", { session_id: "sess-a", agent_id: "agent-1", after: null });
    await invoke("chat:attachReady", String(first.stream_id));
    const second = await invoke("chat:open", { session_id: "sess-b", agent_id: "agent-1", after: null });
    for (let i = 0; i < 50; i += 1) {
      const streams = mocks.request.mock.calls.filter(([url]) => String(url).includes("/stream"));
      if (streams.length >= 2) break;
      await flushMicrotasks();
    }
    await invoke("chat:attachReady", String(second.stream_id));

    const superseded = rendererEnvelopes().find(
      (envelope) => envelope.event.type === "CHAT_STREAM_SUPERSEDED",
    );
    expect(superseded).toMatchObject({ stream_id: String(first.stream_id), session_id: "sess-a" });
    expect(superseded?.event.value).toMatchObject({
      session_id: "sess-a", stream_id: String(first.stream_id), generation: 1, reason: "replaced",
    });

    streamA.push(sseFrame({ type: "REPLY_START", reply_id: "r-a" }));
    await flushMicrotasks();
    expect(rendererEnvelopes().filter((envelope) => envelope.stream_id === String(first.stream_id))).toHaveLength(1);
  });

  it("快照写游标：返回旧 last_known_cursor 并保留 round_start_cursor", async () => {
    installWindow();
    mocks.request.mockResolvedValue(jsonResponse({
      session_id: "sess-1", agent_id: "agent-1", editing: false, messages: [],
      event_cursor: "c1", round_start_cursor: "c1",
    }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const first = await invoke("chat:snapshot", "sess-1");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ event_cursor: "c1", round_start_cursor: "c1", last_known_cursor: null });

    mocks.request.mockResolvedValue(jsonResponse({
      session_id: "sess-1", agent_id: "agent-1", editing: false, messages: [],
      event_cursor: "c2", round_start_cursor: "c1",
    }));
    const second = await invoke("chat:snapshot", "sess-1");
    expect(second.body).toMatchObject({ event_cursor: "c2", round_start_cursor: "c1", last_known_cursor: "c1" });
  });

  it("登出全量取消：发 SUPERSEDED(cancelled) 并清空；窗口销毁静默清理", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);

    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    await invoke("chat:attachReady", String(opened.stream_id));
    cancelAllChatSubscriptions();
    const cancelled = rendererEnvelopes().find(
      (envelope) => envelope.event.type === "CHAT_STREAM_SUPERSEDED",
    );
    expect(cancelled?.event.value).toMatchObject({ reason: "cancelled" });

    mocks.request.mockResolvedValue(new Response(controlledStream().body, { status: 200 }));
    const reopened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    mocks.sent = [];
    cancelChatSubscriptionsForWindow(mocks.windowId);
    expect(rendererEnvelopes()).toHaveLength(0); // 窗口销毁不再发事件
    expect((await invoke("chat:close", {
      session_id: "sess-1", stream_id: String(reopened.stream_id),
    })).result).toBe("cancelled");
  });

  it("attach 前 4MiB 字节上限溢出：广播 TRANSPORT_ERROR 且后续事件不再投递", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);
    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    expect(opened).toMatchObject({ ok: true });
    await waitForRequests(1);

    const chunk = "x".repeat(1.6 * 1024 * 1024);
    for (let seq = 1; seq <= 3; seq += 1) {
      stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: chunk }));
    }
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1); // 溢出前不投递（未 attach），只有 TRANSPORT_ERROR
    expect(envelopes[0]?.event.type).toBe("TRANSPORT_ERROR");

    stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: "late" }));
    stream.end();
    await flushMicrotasks();
    expect(rendererEnvelopes()).toHaveLength(1);
  });

  it("consumeStream 主动 abort 静默：close 后续帧不投递且无 TRANSPORT_ERROR", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);
    const opened = await invoke("chat:open", { session_id: "sess-2", agent_id: "agent-1", after: null });
    const streamId = String(opened.stream_id);
    await waitForRequests(1);
    await invoke("chat:attachReady", streamId);

    stream.push(sseFrame({ type: "REPLY_START", reply_id: "r-9" }));
    await flushMicrotasks();
    let envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({ stream_id: streamId, seq: 1, session_id: "sess-2" });
    expect(envelopes[0]?.event.type).toBe("REPLY_START");

    await invoke("chat:close", { session_id: "sess-2", stream_id: streamId });
    stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-9", block_id: "b-9", delta: "迟到帧" }));
    stream.end();
    await flushMicrotasks();
    envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1); // 迟到帧被旧代际门拒绝
    expect(envelopes.some((envelope) => envelope.event.type === "TRANSPORT_ERROR")).toBe(false);
  });

  it("非主动断线：广播 TRANSPORT_ERROR，重开得新代际（已收 REPLY_END 同样重连）", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);
    const first = await invoke("chat:open", { session_id: "sess-3", agent_id: "agent-1", after: null });
    await waitForRequests(1);
    await invoke("chat:attachReady", String(first.stream_id));
    stream.push(sseFrame({ type: "REPLY_END", reply_id: "r-3", finished_reason: "completed" }));
    await flushMicrotasks();

    stream.end(); // 流结束：订阅寿命结束，不是正常收尾
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(2);
    expect(envelopes[1]?.event.type).toBe("TRANSPORT_ERROR");
    expect(envelopes[1]?.seq).toBe(2);
    expect(String(envelopes[1]?.event.message ?? "")).toContain("连接中断");

    const second = await invoke("chat:open", { session_id: "sess-3", agent_id: "agent-1", after: null });
    expect(second.stream_id).toBe("2");
  });
});

describe("附属订阅接线（§11.17.12）", () => {
  it("焦点会话建立即读团队详情，成员事件经 chat:subagent-event 投出；显式关闭全量撤销", async () => {
    installWindow();
    const focus = controlledStream();
    const member = controlledStream();
    const signals: AbortSignal[] = [];
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/v1/chat/sess-1/team") {
        return jsonResponse({
          team: {
            id: "team-1",
            leader: { agent_id: "a-leader", session_id: "sess-1", name: "工作台" },
            members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running" }],
          },
        });
      }
      if (url === "/sessions/s-worker/messages?agent_id=a-worker&limit=200") {
        return jsonResponse({
          messages: [{
            id: "m-seed", role: "assistant",
            content: [{ type: "text", id: "b-seed", text: "此前汇报" }],
          }],
          event_cursor: null,
          has_more: false,
        });
      }
      if (url === "/sessions/s-worker/stream?agent_id=a-worker") {
        if (init?.signal) signals.push(init.signal);
        return new Response(member.body, { status: 200 });
      }
      if (url.startsWith("/sessions/sess-1/stream")) return new Response(focus.body, { status: 200 });
      return jsonResponse({ team: null });
    });
    registerChatIpc(() => fakeWindowRef.current as never);

    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(opened.stream_id));
    await flushMicrotasks();

    member.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-w", block_id: "b-w", delta: "成员输出" }));
    await flushMicrotasks();
    const subagentEvents = mocks.sent
      .filter((item) => item.channel === "chat:subagent-event")
      .map((item) => item.payload as Record<string, unknown>);
    expect(subagentEvents).toHaveLength(2);
    // 种子历史先于实时事件到达同一通道
    expect(subagentEvents[0]).toMatchObject({
      leader_session_id: "sess-1",
      session_id: "s-worker",
      event: {
        type: "CUSTOM:chat_subagent_history",
        name: "chat_subagent_history",
        has_more: false,
        messages: [{ message_id: "m-seed", role: "assistant" }],
      },
    });
    expect(subagentEvents[1]).toMatchObject({
      leader_session_id: "sess-1",
      session_id: "s-worker",
      event: { type: "TEXT_BLOCK_DELTA", reply_id: "r-w", block_id: "b-w", delta: "成员输出" },
    });

    focus.push(sseFrame({ type: "REPLY_START", reply_id: "r-focus" }));
    await flushMicrotasks();
    expect(rendererEnvelopes().some((envelope) => envelope.event.type === "REPLY_START")).toBe(true);

    const closed = await invoke("chat:close", { session_id: "sess-1", stream_id: String(opened.stream_id) });
    expect(closed.result).toBe("cancelled");
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
    member.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-w", block_id: "b-w", delta: "late" }));
    await flushMicrotasks();
    expect(mocks.sent.filter((item) => item.channel === "chat:subagent-event")).toHaveLength(2);
  });

  it("焦点流收到 team_updated 重读团队详情；切换会话顶替旧代际撤销旧成员订阅", async () => {
    installWindow();
    const focusA = controlledStream();
    const focusB = controlledStream();
    const memberA = controlledStream();
    const teamA = {
      id: "team-a",
      leader: { agent_id: "a-leader", session_id: "sess-a", name: "工作台" },
      members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running" }],
    };
    let teamReads = 0;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/v1/chat/sess-a/team") {
        teamReads += 1;
        return jsonResponse({ team: teamA });
      }
      if (url === "/v1/chat/sess-b/team") return jsonResponse({ team: null });
      if (url === "/sessions/s-worker/messages?agent_id=a-worker&limit=200") {
        return jsonResponse({ messages: [], event_cursor: null, has_more: false });
      }
      if (url === "/sessions/s-worker/stream?agent_id=a-worker") {
        return new Response(memberA.body, { status: 200 });
      }
      if (url.startsWith("/sessions/sess-a/stream")) return new Response(focusA.body, { status: 200 });
      if (url.startsWith("/sessions/sess-b/stream")) return new Response(focusB.body, { status: 200 });
      return jsonResponse({ team: null });
    });
    registerChatIpc(() => fakeWindowRef.current as never);

    const first = await invoke("chat:open", { session_id: "sess-a", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(first.stream_id));
    await flushMicrotasks();
    const readsAfterOpen = teamReads;
    focusA.push(sseFrame({ type: "CUSTOM", name: "team_updated", value: {} }));
    await flushMicrotasks();
    await vi.waitFor(() => expect(teamReads).toBeGreaterThan(readsAfterOpen));
    expect(rendererEnvelopes().some((envelope) => envelope.event.type === "CUSTOM:chat_team_updated")).toBe(true);

    const seedCount = mocks.sent.filter((item) => item.channel === "chat:subagent-event").length;
    expect(seedCount).toBeGreaterThan(0);
    const second = await invoke("chat:open", { session_id: "sess-b", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(second.stream_id));
    await flushMicrotasks();
    memberA.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-w", block_id: "b-w", delta: "迟到" }));
    await flushMicrotasks();
    expect(mocks.sent.filter((item) => item.channel === "chat:subagent-event")).toHaveLength(seedCount);
  });

  it("chat:team IPC 只透传安全团队形状，失败与非法载荷显式状态", async () => {
    installWindow();
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/v1/chat/sess-1/team") {
        return jsonResponse({
          team: {
            id: "team-1",
            leader: { agent_id: "a-leader", session_id: "sess-1", name: "工作台", secret: "drop" },
            members: [{
              agent_id: "a-worker", session_id: "s-worker", name: "检索员",
              status: "running", secret: "drop",
            }],
          },
        });
      }
      if (url === "/v1/chat/sess-2/team") return jsonResponse({ team: null });
      if (url === "/v1/chat/sess-3/team") return jsonResponse({ detail: "内核不可用" }, 404);
      return jsonResponse({});
    });
    registerChatIpc(() => fakeWindowRef.current as never);

    const ok = await invoke("chat:team", "sess-1") as { status: number; body: { team: Record<string, unknown> } };
    expect(ok.status).toBe(200);
    expect(ok.body.team).toEqual({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "sess-1", name: "工作台" },
      members: [{
        agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running",
        last_reply_finished_reason: "", role: "",
      }],
    });
    expect(JSON.stringify(ok)).not.toContain("drop");
    expect(await invoke("chat:team", "sess-2")).toMatchObject({ status: 200, body: { team: null } });
    expect(await invoke("chat:team", "sess-3")).toMatchObject({ status: 404 });
    expect(await invoke("chat:team", "")).toMatchObject({ status: 422 });
  });
});

describe("账号切换与登出隔离（复审收口）", () => {
  it("停内核前 cancelAllChatStreams 中止焦点与附属 SSE 并清注册表", async () => {
    installWindow();
    const focusStream = controlledStream();
    const memberStream = controlledStream();
    const signals = new Map<string, AbortSignal[]>();
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      const pushSignal = (key: string): void => {
        const list = signals.get(key) ?? [];
        if (init?.signal != null) list.push(init.signal);
        signals.set(key, list);
      };
      if (url === "/v1/chat/sess-1/team") {
        return jsonResponse({
          team: {
            id: "team-1",
            leader: { agent_id: "a-leader", session_id: "sess-1", name: "工作台" },
            members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running" }],
          },
        });
      }
      if (url === "/sessions/s-worker/messages?agent_id=a-worker&limit=200") {
        return jsonResponse({ messages: [], event_cursor: null, has_more: false });
      }
      if (url === "/sessions/s-worker/stream?agent_id=a-worker") {
        pushSignal("member");
        return new Response(memberStream.body, { status: 200 });
      }
      if (url.startsWith("/sessions/sess-1/stream")) {
        pushSignal("focus");
        return new Response(focusStream.body, { status: 200 });
      }
      if (url === "/v1/chat/sess-1/snapshot") {
        return jsonResponse({
          session_id: "sess-1", agent_id: "a-leader", editing: false, messages: [],
          event_cursor: "cur-1", round_start_cursor: "cur-1",
        });
      }
      return jsonResponse({});
    });
    registerChatIpc(() => fakeWindowRef.current as never);
    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(opened.stream_id));
    await vi.waitFor(() => expect(signals.get("member")?.length ?? 0).toBeGreaterThan(0));
    await vi.waitFor(() => expect(signals.get("focus")?.length ?? 0).toBeGreaterThan(0));

    await cancelAllChatStreams();
    expect(signals.get("focus")?.[0]?.aborted).toBe(true);
    expect(signals.get("member")?.[0]?.aborted).toBe(true);
    expect(chatSubscriptionRegistry.currentEntry(String(opened.stream_id))).toBeNull();
  });

  it("账号变化主动撤销焦点/附属订阅与游标：迟到事件不投出，不等下一次 chat IPC", async () => {
    installWindow();
    const focusStream = controlledStream();
    const memberStream = controlledStream();
    const signals = new Map<string, AbortSignal[]>();
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      const pushSignal = (key: string): void => {
        const list = signals.get(key) ?? [];
        if (init?.signal != null) list.push(init.signal);
        signals.set(key, list);
      };
      if (url === "/v1/chat/sess-1/team") {
        return jsonResponse({
          team: {
            id: "team-1",
            leader: { agent_id: "a-leader", session_id: "sess-1", name: "工作台" },
            members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running" }],
          },
        });
      }
      if (url === "/sessions/s-worker/messages?agent_id=a-worker&limit=200") {
        return jsonResponse({ messages: [], event_cursor: null, has_more: false });
      }
      if (url === "/sessions/s-worker/stream?agent_id=a-worker") {
        pushSignal("member");
        return new Response(memberStream.body, { status: 200 });
      }
      if (url.startsWith("/sessions/sess-1/stream")) {
        pushSignal("focus");
        return new Response(focusStream.body, { status: 200 });
      }
      if (url === "/v1/chat/sess-1/snapshot") {
        return jsonResponse({
          session_id: "sess-1", agent_id: "a-leader", editing: false, messages: [],
          event_cursor: "cur-1", round_start_cursor: "cur-1",
        });
      }
      return jsonResponse({});
    });
    registerChatIpc(() => fakeWindowRef.current as never);

    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(opened.stream_id));
    await vi.waitFor(() => expect(
      mocks.sent.filter((item) => item.channel === "chat:subagent-event"),
    ).toHaveLength(1));
    expect((await invoke("chat:snapshot", "sess-1")).status).toBe(200);
    expect(chatSubscriptionRegistry.getCursor("sess-1")).toBe("cur-1");

    switchAccount("account-b");
    // 不等下一次 chat IPC：订阅、附属连接与游标立即撤销
    expect(chatSubscriptionRegistry.getCursor("sess-1")).toBeNull();
    expect(chatSubscriptionRegistry.currentEntry(String(opened.stream_id))).toBeNull();
    expect(signals.get("focus")?.[0]?.aborted).toBe(true);
    expect(signals.get("member")?.[0]?.aborted).toBe(true);

    const sentAfterSwitch = mocks.sent.length;
    focusStream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-old", block_id: "b-old", delta: "旧焦点" }));
    memberStream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-w", block_id: "b-w", delta: "旧成员" }));
    await flushMicrotasks();
    expect(mocks.sent.length).toBe(sentAfterSwitch);
    expect(mocks.sent.some((item) => item.channel === "chat:subagent-event"
      && (item.payload as Record<string, unknown>).event !== undefined
      && String(JSON.stringify(item.payload)).includes("旧成员"))).toBe(false);

    // 新账号重新打开会话不受旧代际干扰
    const reopened = await invoke("chat:open", { session_id: "sess-2", agent_id: "a-leader", after: null });
    expect(reopened).toMatchObject({ ok: true });
  });

  it("切账号/登出期间在途的团队详情、成员流建立、IPC 返回与焦点流一律丢弃", async () => {
    installWindow();
    const focusStream = controlledStream();
    const memberStream = controlledStream();
    let resolveTeam!: (response: Response) => void;
    const teamResponse = new Promise<Response>((resolve) => { resolveTeam = resolve; });
    let memberOpened = 0;
    mocks.request.mockImplementation(async (url: string) => {
      if (url === "/v1/chat/sess-1/team") return teamResponse;
      if (url === "/sessions/s-worker/messages?agent_id=a-worker&limit=200") {
        return jsonResponse({ messages: [], event_cursor: null, has_more: false });
      }
      if (url === "/sessions/s-worker/stream?agent_id=a-worker") {
        memberOpened += 1;
        return new Response(memberStream.body, { status: 200 });
      }
      if (url.startsWith("/sessions/sess-1/stream")) {
        return new Response(focusStream.body, { status: 200 });
      }
      if (url === "/v1/chat/sess-1/snapshot") {
        return jsonResponse({
          session_id: "sess-1", agent_id: "a-leader", editing: false, messages: [],
          event_cursor: "cur-1",
        });
      }
      return jsonResponse({});
    });
    registerChatIpc(() => fakeWindowRef.current as never);
    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "a-leader", after: null });
    await invoke("chat:attachReady", String(opened.stream_id));
    await waitForCalls(2); // focus stream + team detail

    // 登出期间迟到的团队详情不得建种子/成员流
    switchAccount(null);
    resolveTeam(jsonResponse({
      team: {
        id: "team-old",
        leader: { agent_id: "a-leader", session_id: "sess-1", name: "旧账号团队" },
        members: [{ agent_id: "a-worker", session_id: "s-worker", name: "旧成员", status: "running" }],
      },
    }));
    await flushMicrotasks();
    expect(memberOpened).toBe(0);
    expect(mocks.sent.some((item) => item.channel === "chat:subagent-event")).toBe(false);

    // 新账号活动期间发起的 IPC：切账号后返回未登录/丢弃，不回传旧数据
    switchAccount("account-a");
    const deferred: Array<{ channel: string; args: unknown[]; resolve: (response: Response) => void }> = [];
    const bodies: Record<string, unknown> = {
      "chat:team": { team: { id: "old-team", leader: { agent_id: "a", session_id: "s-1", name: "旧团队" }, members: [] } },
      "chat:snapshot": { session_id: "sess-1", agent_id: "a", editing: false, messages: [], event_cursor: "old" },
      "chat:history": { messages: [], event_cursor: "old", has_more: false },
      "chat:send": { status: "accepted", session_id: "old-session" },
    };
    mocks.request.mockImplementation((url: string) => new Promise<Response>((resolve) => {
      const channel = url.includes("/team") ? "chat:team"
        : url.includes("/snapshot") ? "chat:snapshot"
          : url.includes("/history") ? "chat:history" : "chat:send";
      deferred.push({ channel, args: [], resolve });
    }));

    const cases: Array<{ channel: string; args: unknown[] }> = [
      { channel: "chat:team", args: ["sess-1"] },
      { channel: "chat:snapshot", args: ["sess-1"] },
      { channel: "chat:history", args: [{ sessionId: "sess-1" }] },
      {
        channel: "chat:send",
        args: [{
          client_message_id: "11111111-1111-4111-8111-111111111111",
          owner_type: "session", owner_id: "sess-1",
          payload: { text: "旧消息", model_id: "model-a" },
        }],
      },
    ];
    for (const item of cases) {
      const pending = invoke(item.channel, ...item.args);
      await vi.waitFor(() => expect(deferred).toHaveLength(1));
      const flight = deferred.shift()!;
      switchAccount("account-b");
      flight.resolve(jsonResponse(bodies[item.channel] as Record<string, unknown>));
      const result = await pending as { status: number; body?: Record<string, unknown> };
      expect(result.status).toBe(401);
      expect(JSON.stringify(result)).not.toContain("old");
      expect(JSON.stringify(result)).not.toContain("旧");
      switchAccount("account-a");
    }
  });
});
