// 附属订阅（§11.17.12）：成员建立先读官方消息历史做种子，再按游标接实时流；
// 失败/意外结束只发该成员「详情暂不可用」，不自动重连。

import { describe, expect, it, vi } from "vitest";
import {
  createAttachedSubscriptions,
  parseTeamDetail,
  type SubagentEventEnvelope,
  type TeamDetail,
} from "../chat-attached-subscriptions";

const team: TeamDetail = {
  id: "team-1",
  leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
  members: [{ agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running", role: "created" }],
};

const HISTORY_URL = "/sessions/s-worker/messages?agent_id=a-worker&limit=200";
const STREAM_URL = "/sessions/s-worker/stream?agent_id=a-worker";

function historyBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    messages: [{
      id: "m1",
      role: "assistant",
      content: [{ type: "text", id: "b1", text: "已完成检索" }],
    }],
    event_cursor: "cur-1",
    has_more: false,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const encoder = new TextEncoder();
  return {
    body,
    push: (event: Record<string, unknown>) => controller.enqueue(
      encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
    ),
    end: () => controller.close(),
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const seedEvent = (overrides: Record<string, unknown> = {}) => ({
  type: "CUSTOM:chat_subagent_history",
  name: "chat_subagent_history",
  messages: [{
    message_id: "m1",
    role: "assistant",
    blocks: [{ type: "text", id: "b1", markdown: "已完成检索", stream_state: "done" }],
  }],
  has_more: false,
  ...overrides,
});

describe("附属订阅", () => {
  it("先发历史种子，再按游标接实时流并带 Leader 来源标识", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ has_more: true }));
      if (url === `${STREAM_URL}&after=cur-1`) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    await attached.sync(team, "s-leader", "gen-1");

    expect(kernelFetch).toHaveBeenNthCalledWith(
      1,
      HISTORY_URL,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(kernelFetch).toHaveBeenNthCalledWith(
      2,
      `${STREAM_URL}&after=cur-1`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(sent).toEqual([{
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: seedEvent({ has_more: true }),
    }]);

    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "好" });
    await flushMicrotasks();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: { type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "好" },
    });
    attached.closeAll();
  });

  it("种子游标为空时实时流不带 after；种子如实透出 has_more 与本页消息", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        return jsonResponse(historyBody({ messages: [], event_cursor: null, has_more: true }));
      }
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    await attached.sync(team, "s-leader", "gen-1");
    expect(kernelFetch).toHaveBeenNthCalledWith(2, STREAM_URL, expect.anything());
    expect(sent).toEqual([{
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: seedEvent({ messages: [], has_more: true }),
    }]);
    attached.closeAll();
  });

  it("成员事件走同一安全投影：原始工具输入不外发", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");

    stream.push({ type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "Read" });
    stream.push({
      type: "TOOL_CALL_DELTA", reply_id: "r1", tool_call_id: "t1",
      delta: "{\"file_path\":\"/workspace/secret.docx\"}",
    });
    await flushMicrotasks();
    stream.push({ type: "TOOL_CALL_END", reply_id: "r1", tool_call_id: "t1" });
    await flushMicrotasks();

    const serialized = JSON.stringify(sent);
    expect(serialized).toContain("CUSTOM:chat_subagent_history");
    expect(serialized).not.toContain("TOOL_CALL_DELTA");
    expect(serialized).not.toContain('"input"');
    expect(serialized).not.toContain("file_path");
    const summary = sent.find((item) => item.event.type === "CUSTOM:chat_tool_summary");
    expect(summary).toMatchObject({
      session_id: "s-worker",
      event: { title: "读取文件", summary: "读取文件 · /workspace/secret.docx" },
    });
    attached.closeAll();
  });

  it("全量撤销后上游连接被 abort，迟到事件不再投出", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const signals: AbortSignal[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) {
        if (init?.signal !== undefined) signals.push(init.signal);
        return new Response(stream.body, { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    expect(sent).toHaveLength(1); // 种子已发
    attached.closeAll();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);

    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "late" });
    await flushMicrotasks();
    expect(sent).toHaveLength(1);
    attached.closeAll();
  });

  it("新焦点代际接管：旧代际迟到种子响应与实时事件一律丢弃，不串到新会话", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const streams: Array<ReturnType<typeof controlledStream>> = [];
    let resolveOldHistory!: (response: Response) => void;
    const oldHistory = new Promise<Response>((resolve) => { resolveOldHistory = resolve; });
    const nextTeam: TeamDetail = {
      id: "team-2",
      leader: { agent_id: "a-leader-2", session_id: "s-leader-2", name: "工作台二" },
      members: [{ agent_id: "a-worker-2", session_id: "s-worker-2", name: "汇总员", status: "running", role: "created" }],
    };
    const newHistoryUrl = "/sessions/s-worker-2/messages?agent_id=a-worker-2&limit=200";
    const newStreamUrl = "/sessions/s-worker-2/stream?agent_id=a-worker-2&after=cur-2";
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return oldHistory;
      if (url === newHistoryUrl) {
        return jsonResponse(historyBody({ event_cursor: "cur-2", has_more: false }));
      }
      if (url === newStreamUrl) {
        const stream = controlledStream();
        streams.push(stream);
        return new Response(stream.body, { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    const first = attached.sync(team, "s-leader", "gen-1");
    await flushMicrotasks();
    const second = attached.sync(nextTeam, "s-leader-2", "gen-2");
    await second;
    expect(sent).toHaveLength(1);
    expect(sent[0].leader_session_id).toBe("s-leader-2");
    expect(sent[0].session_id).toBe("s-worker-2");
    streams[0].push({ type: "TEXT_BLOCK_DELTA", reply_id: "r-new", block_id: "b-new", delta: "新" });
    await flushMicrotasks();

    // 旧代际历史响应迟到：不得发种子、不得开旧成员流
    resolveOldHistory(jsonResponse(historyBody({ event_cursor: "cur-old" })));
    await first;
    expect(sent.map((item) => item.session_id)).toEqual(["s-worker-2", "s-worker-2"]);
    expect(kernelFetch.mock.calls.some(([url]) => String(url) === `${STREAM_URL}&after=cur-old`)).toBe(false);
    attached.closeAll();
  });

  it("种子读取失败（非 2xx）只发该成员详情暂不可用，不建流；下次同步重建成功", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        if (kernelFetch.mock.calls.filter(([u]) => u === HISTORY_URL).length === 1) {
          return jsonResponse({ detail: "down" }, 503);
        }
        return jsonResponse(historyBody({ event_cursor: null }));
      }
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    await attached.sync(team, "s-leader", "gen-1");
    expect(sent).toEqual([{
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    }]);
    expect(kernelFetch.mock.calls.some(([url]) => String(url).startsWith(STREAM_URL))).toBe(false);

    await attached.sync(team, "s-leader", "gen-1");
    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "恢复" });
    await flushMicrotasks();
    expect(sent).toHaveLength(3);
    expect(sent[1].event.type).toBe("CUSTOM:chat_subagent_history");
    expect(sent[2].event.type).toBe("TEXT_BLOCK_DELTA");
    attached.closeAll();
  });

  it("种子载荷缺 messages 或非法 JSON 转详情暂不可用", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const kernelFetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ event_cursor: "cur-1" }))
      .mockResolvedValueOnce(new Response("not-json", {
        status: 200, headers: { "content-type": "application/json" },
      }));
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    await attached.sync(team, "s-leader", "gen-1");
    await attached.sync(team, "s-leader", "gen-1");

    expect(sent).toHaveLength(2);
    expect(sent.every((item) =>
      item.event.type === "CUSTOM:chat_subagent_unavailable"
      && item.session_id === "s-worker")).toBe(true);
    expect(kernelFetch.mock.calls.every(([url]) => String(url) === HISTORY_URL)).toBe(true);
    attached.closeAll();
  });

  it("成员流建立失败：已发种子后转详情暂不可用", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) return jsonResponse({ detail: "down" }, 503);
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");

    expect(sent.map((item) => item.event.type)).toEqual([
      "CUSTOM:chat_subagent_history",
      "CUSTOM:chat_subagent_unavailable",
    ]);
    attached.closeAll();
  });

  it("Leader 会话不建订阅；成员被移除时该成员连接被撤销", async () => {
    const signals: AbortSignal[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string, init?: { signal?: AbortSignal }) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) {
        if (init?.signal !== undefined) signals.push(init.signal);
        return new Response(stream.body, { status: 200 });
      }
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: () => {} });
    const withLeaderInMembers: TeamDetail = {
      ...team,
      members: [
        { agent_id: "a-leader", session_id: "s-leader", name: "工作台", status: "running", role: "" },
        ...team.members,
      ],
    };
    await attached.sync(withLeaderInMembers, "s-leader", "gen-1");
    expect(kernelFetch.mock.calls.some(([url]) => String(url).includes("s-leader"))).toBe(false);
    expect(kernelFetch.mock.calls.filter(([url]) => url === HISTORY_URL)).toHaveLength(1);
    expect(kernelFetch.mock.calls.filter(([url]) => url === STREAM_URL)).toHaveLength(1);
    expect(signals).toHaveLength(1);

    await attached.sync({ ...team, members: [] }, "s-leader", "gen-1");
    expect(signals[0].aborted).toBe(true);
    attached.closeAll();
  });

  it("成员流意外结束只发该成员不可用，不产生 TRANSPORT_ERROR、不自动重连", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "片段" });
    await flushMicrotasks();
    stream.end();
    await vi.waitFor(() => expect(sent).toHaveLength(3));

    expect(sent[2]).toEqual({
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    });
    expect(sent.some((item) => item.event.type === "TRANSPORT_ERROR")).toBe(false);
    // 不自动重连：只多一次 checkpoint 对账读取，成员流不重开
    expect(kernelFetch.mock.calls.filter(([url]) => String(url).startsWith(STREAM_URL))).toHaveLength(1);
    expect(kernelFetch.mock.calls.filter(([url]) => url === HISTORY_URL)).toHaveLength(2);
    attached.closeAll();
  });

  it("畸形种子消息投影失败转详情暂不可用并清理条目，下次同步可重建", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    let historyCalls = 0;
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        historyCalls += 1;
        if (historyCalls === 1) return jsonResponse(historyBody({ messages: [null] }));
        return jsonResponse(historyBody({ event_cursor: null }));
      }
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });

    await attached.sync(team, "s-leader", "gen-1");
    expect(sent).toEqual([{
      leader_session_id: "s-leader",
      session_id: "s-worker",
      event: { type: "CUSTOM:chat_subagent_unavailable", name: "chat_subagent_unavailable" },
    }]);
    expect(kernelFetch.mock.calls.some(([url]) => String(url).startsWith(STREAM_URL))).toBe(false);

    await attached.sync(team, "s-leader", "gen-1");
    expect(historyCalls).toBe(2);
    expect(sent).toHaveLength(2);
    expect(sent[1].event.type).toBe("CUSTOM:chat_subagent_history");
    attached.closeAll();
  });

  it("失败通知发送异常仍清理条目，后续同步可重建", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    let historyCalls = 0;
    let throwOnUnavailable = true;
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        historyCalls += 1;
        if (historyCalls === 1) return jsonResponse({ detail: "down" }, 503);
        return jsonResponse(historyBody({ event_cursor: null }));
      }
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({
      kernelFetch,
      send: (payload) => {
        if (throwOnUnavailable && payload.event.type === "CUSTOM:chat_subagent_unavailable") {
          throw new Error("通知发送失败");
        }
        sent.push(payload);
      },
    });

    await expect(attached.sync(team, "s-leader", "gen-1")).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
    throwOnUnavailable = false;
    await attached.sync(team, "s-leader", "gen-1");
    expect(historyCalls).toBe(2);
    expect(sent).toHaveLength(1);
    expect(sent[0].event.type).toBe("CUSTOM:chat_subagent_history");
    attached.closeAll();
  });

  it("种子与开流之间 checkpoint 推进：新种子对账先于缓冲事件，去重已含回复不漏最终回复", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    let historyReads = 0;
    let resolveReconcile!: (response: Response) => void;
    const reconcileResponse = new Promise<Response>((resolve) => {
      resolveReconcile = resolve;
    });
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        historyReads += 1;
        if (historyReads === 1) {
          return jsonResponse(historyBody({
            event_cursor: "cur-0",
            messages: [{
              id: "m-old", role: "assistant",
              content: [{ type: "text", id: "b-old", text: "旧回复" }],
            }],
          }));
        }
        return reconcileResponse;
      }
      if (url === `${STREAM_URL}&after=cur-0`) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    expect(historyReads).toBe(1); // 开流前只有初始种子

    // 开流后官方裁剪 replay log 只剩终态事件；同时有新 reply 的实时事件缓冲
    stream.push({ type: "REPLY_END", reply_id: "m-final", finished_reason: "completed" });
    stream.push({
      type: "TEXT_BLOCK_DELTA", reply_id: "m-next", block_id: "b-next", delta: "后续",
    });
    await flushMicrotasks();
    expect(historyReads).toBe(2); // 首个流事件确认订阅生效后触发 checkpoint 对账
    expect(sent).toHaveLength(1); // 对账完成前实时事件不得先于新种子

    resolveReconcile(jsonResponse(historyBody({
      event_cursor: "cur-1",
      messages: [
        { id: "m-old", role: "assistant", content: [{ type: "text", id: "b-old", text: "旧回复" }] },
        { id: "m-final", role: "assistant", content: [{ type: "text", id: "b-final", text: "最终回复" }] },
      ],
    })));
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.map((item) => item.event.type)).toEqual([
      "CUSTOM:chat_subagent_history",
      "CUSTOM:chat_subagent_history",
      "TEXT_BLOCK_DELTA",
    ]);
    const reconciled = sent[1].event;
    expect((reconciled.messages as Array<{ message_id: string }>).map((m) => m.message_id))
      .toEqual(["m-old", "m-final"]);
    expect(JSON.stringify(reconciled)).toContain("最终回复");
    // 已含于新种子的 m-final 终态事件被去重；新 reply 事件按序保留
    expect(sent.some((item) => item.event.type === "REPLY_END")).toBe(false);
    expect(sent[2]).toMatchObject({
      event: { type: "TEXT_BLOCK_DELTA", reply_id: "m-next", delta: "后续" },
    });
    attached.closeAll();
  });

  it("checkpoint 未推进：确认订阅后只释放缓冲事件，不重发种子", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    let historyReads = 0;
    let resolveReconcile!: (response: Response) => void;
    const reconcileResponse = new Promise<Response>((resolve) => {
      resolveReconcile = resolve;
    });
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        historyReads += 1;
        if (historyReads === 1) return jsonResponse(historyBody({ event_cursor: "cur-0" }));
        return reconcileResponse;
      }
      if (url === `${STREAM_URL}&after=cur-0`) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "片段" });
    await flushMicrotasks();
    expect(historyReads).toBe(2);
    expect(sent).toHaveLength(1); // 对账完成前只发过初始种子
    resolveReconcile(jsonResponse(historyBody({ event_cursor: "cur-0" })));
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.map((item) => item.event.type)).toEqual([
      "CUSTOM:chat_subagent_history",
      "TEXT_BLOCK_DELTA",
    ]);
    attached.closeAll();
  });

  it("对账重读失败不拆健康订阅：缓冲事件照常投出，后续事件继续实时", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    let historyReads = 0;
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) {
        historyReads += 1;
        if (historyReads === 1) return jsonResponse(historyBody({ event_cursor: "cur-0" }));
        return new Response("boom", { status: 503 });
      }
      if (url === `${STREAM_URL}&after=cur-0`) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "片段" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(historyReads).toBe(2);
    expect(sent.map((item) => item.event.type)).toEqual([
      "CUSTOM:chat_subagent_history",
      "TEXT_BLOCK_DELTA",
    ]);
    stream.push({ type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "续" });
    await vi.waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.some((item) => item.event.type === "CUSTOM:chat_subagent_unavailable")).toBe(false);
    attached.closeAll();
  });

  it("成员流裸 CUSTOM 帧经 parseEventStream 归一后正常投影（消费端不再二次归一）", async () => {
    const sent: SubagentEventEnvelope[] = [];
    const stream = controlledStream();
    const kernelFetch = vi.fn(async (url: string) => {
      if (url === HISTORY_URL) return jsonResponse(historyBody({ event_cursor: null }));
      if (url === STREAM_URL) return new Response(stream.body, { status: 200 });
      throw new Error(`unexpected url ${url}`);
    });
    const attached = createAttachedSubscriptions({ kernelFetch, send: (payload) => sent.push(payload) });
    await attached.sync(team, "s-leader", "gen-1");
    stream.push({
      type: "CUSTOM", name: "state_updated",
      value: {
        tasks_context: {
          tasks: [{ id: "t1", subject: "整理附件", state: "pending", blocks: [], blocked_by: [] }],
        },
      },
    });
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(1));
    expect(sent[1].event).toMatchObject({
      type: "CUSTOM:chat_checklist_updated",
      tasks: [{ id: "t1", subject: "整理附件", state: "pending" }],
    });
    attached.closeAll();
  });

  it("parseTeamDetail 只保留安全字段并丢弃非法载荷", () => {
    expect(parseTeamDetail(null)).toBeNull();
    expect(parseTeamDetail({ id: "team-1" })).toBeNull();
    expect(parseTeamDetail({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [
        {
          agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running",
          last_reply_finished_reason: "error", secret: "drop",
        },
        { agent_id: "", session_id: "s-x", name: "坏", status: "idle" },
        {
          agent_id: "a-2", session_id: "s-2", name: "写作", status: "idle",
          last_reply_finished_reason: "bogus",
        },
        null,
      ],
      extra: "drop",
    })).toEqual({
      id: "team-1",
      leader: { agent_id: "a-leader", session_id: "s-leader", name: "工作台" },
      members: [
        {
          agent_id: "a-worker", session_id: "s-worker", name: "检索员", status: "running",
          last_reply_finished_reason: "error", role: "",
        },
        {
          agent_id: "a-2", session_id: "s-2", name: "写作", status: "idle",
          last_reply_finished_reason: "", role: "",
        },
      ],
    });
  });
});
