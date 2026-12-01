// 聊天窗口重设计 Task 10：SSE 代际传输红测/绿测（计划 §12 Step1；设计 §6.3）。
// 覆盖：attach 前缓冲与旧代际拒绝、event_id 稳定哈希、缓冲上限、心跳零事件、
// 非主动断线安全 TRANSPORT_ERROR、主动 abort 静默。
// Task 12 补移交缺口（chat.ts IPC 层直测三分支）：4MiB 字节上限溢出广播、
// consumeStream 主动 abort 静默、非主动断线 TRANSPORT_ERROR 广播。

import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn(),
  sent: [] as Array<{ channel: string; payload: unknown }>,
  windowId: 7,
  destroyed: false,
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
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));

import { registerChatIpc } from "../chat";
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

describe("chat IPC relay：缓冲上限/断线/abort 三分支", () => {
  it("attach 前 4MiB 字节上限溢出：广播 TRANSPORT_ERROR 且后续事件不再投递", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);
    const opened = await invoke("chat:open", { session_id: "sess-1", agent_id: "agent-1", after: null });
    expect(opened).toMatchObject({ ok: true });

    // 三段 ~1.6MiB delta：第三段使缓冲字节数越过 4MiB → 溢出 → transportFail
    const chunk = "x".repeat(1.6 * 1024 * 1024);
    for (let seq = 1; seq <= 3; seq += 1) {
      stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-1", block_id: "b-1", delta: chunk }));
    }
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1); // 溢出前不投递（未 attach），只有 TRANSPORT_ERROR
    expect(envelopes[0]?.event.type).toBe("TRANSPORT_ERROR");

    // 溢出后代际已丢弃：续推帧与正常收尾均无新投递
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
    await invoke("chat:attachReady", streamId);

    stream.push(sseFrame({ type: "REPLY_START", reply_id: "r-9" }));
    await flushMicrotasks();
    let envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0]).toMatchObject({ stream_id: streamId, seq: 1, session_id: "sess-2" });
    expect(envelopes[0]?.event.type).toBe("REPLY_START");

    await invoke("chat:close", { sessionId: "sess-2" }); // 主动 abort
    stream.push(sseFrame({ type: "TEXT_BLOCK_DELTA", reply_id: "r-9", block_id: "b-9", delta: "迟到帧" }));
    stream.end();
    await flushMicrotasks();
    envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(1); // 迟到帧被旧代际门拒绝
    expect(envelopes.some((envelope) => envelope.event.type === "TRANSPORT_ERROR")).toBe(false);
  });

  it("非主动断线（流收尾未见 REPLY_END）：广播 TRANSPORT_ERROR，重开得新代际", async () => {
    installWindow();
    const stream = controlledStream();
    mocks.request.mockResolvedValue(new Response(stream.body, { status: 200 }));
    registerChatIpc(() => fakeWindowRef.current as never);
    const first = await invoke("chat:open", { session_id: "sess-3", agent_id: "agent-1", after: null });
    await invoke("chat:attachReady", String(first.stream_id));
    stream.push(sseFrame({ type: "TEXT_BLOCK_START", reply_id: "r-3", block_id: "b-3" }));
    await flushMicrotasks();

    stream.end(); // 内核侧连接中断：非主动、无 REPLY_END
    await flushMicrotasks();
    const envelopes = rendererEnvelopes();
    expect(envelopes).toHaveLength(2);
    expect(envelopes[1]?.event.type).toBe("TRANSPORT_ERROR");
    expect(envelopes[1]?.seq).toBe(2); // 同代际内单调递增
    expect(String(envelopes[1]?.event.message ?? "")).toContain("连接中断");

    // 代际已回收：同会话重开得到新 stream_id
    const second = await invoke("chat:open", { session_id: "sess-3", agent_id: "agent-1", after: null });
    expect(String(second.stream_id)).not.toBe(String(first.stream_id));
  });
});
