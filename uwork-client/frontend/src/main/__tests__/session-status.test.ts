/** 会话状态通道（设计 §8.17.4/§11.17.9）：首帧快照、修订号单调、独立重连、告知去重。 */

import { describe, expect, it } from "vitest";
import { SessionStatusChannel } from "../session-status";
import type { SessionStatusEvent, SessionStatusItem } from "../../shared/session-status";

function item(overrides: Partial<SessionStatusItem> = {}): SessionStatusItem {
  return {
    session_id: "session-a",
    agent_id: "agent-a",
    phase: "idle",
    waiting: false,
    title: "标题",
    updated_at: "2026-12-07T10:00:00+00:00",
    unread_position: null,
    status_revision: 1,
    last_terminal_state: null,
    ...overrides,
  };
}

function streamOf(events: object[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(
          `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
        ));
      }
      controller.close();
    },
  });
}

function responseOf(events: object[]): Response {
  return new Response(streamOf(events), {
    status: 200, headers: { "content-type": "text/event-stream" },
  });
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

function createChannel(events: object[], options: {
  active?: () => string | null;
  notices?: string[];
  requests?: number;
} = {}): { channel: SessionStatusChannel; emitted: SessionStatusEvent[] } {
  const emitted: SessionStatusEvent[] = [];
  const channel = new SessionStatusChannel({
    request: async () => {
      if (options.requests !== undefined) options.requests += 1;
      return responseOf(events);
    },
    emit: (event) => emitted.push(event),
    notify: (notice) => options.notices?.push(notice.session_id),
    activeSessionId: options.active ?? (() => null),
    delaysMs: [5],
  });
  return { channel, emitted };
}

describe("SessionStatusChannel", () => {
  it("按修订号合并并丢弃重复增量，标题事件不重复发状态", async () => {
    const { channel, emitted } = createChannel([
      { type: "sessions_snapshot", sessions: [item()] },
      { type: "session_status", session: item({ phase: "running", status_revision: 2 }) },
      { type: "session_status", session: item({ phase: "running", status_revision: 2 }) },
      {
        type: "session_title_changed", session_id: "session-a", title: "新标题",
        status_revision: 3, updated_at: "2026-12-07T10:01:00+00:00",
      },
    ]);
    channel.start();
    await waitFor(() => emitted.length >= 3);
    channel.stop();

    expect(emitted.map((event) => event.type)).toEqual([
      "sessions_snapshot", "session_status", "session_title_changed",
    ]);
    expect(emitted[2]).toMatchObject({ type: "session_title_changed", status_revision: 3 });
  });

  it("终止迁移只告知一次，当前打开会话不告知", async () => {
    const notices: string[] = [];
    let active: string | null = null;
    const terminal = item({
      phase: "idle", status_revision: 2, unread_position: "reply-1",
      last_terminal_state: "completed",
    });
    const { channel } = createChannel([
      { type: "sessions_snapshot", sessions: [item()] },
      { type: "session_status", session: terminal },
      { type: "session_status", session: terminal },
    ], { active: () => active, notices });
    channel.start();
    await waitFor(() => notices.length === 1);
    channel.stop();
    expect(notices).toHaveLength(1);

    active = "session-a";
    const next = createChannel([
      { type: "sessions_snapshot", sessions: [item({ unread_position: "reply-1", status_revision: 2 })] },
      {
        type: "session_status", session: item({
          status_revision: 3, unread_position: "reply-2", last_terminal_state: "failed",
        }),
      },
    ], { active: () => active, notices });
    next.channel.start();
    await new Promise((resolve) => setTimeout(resolve, 30));
    next.channel.stop();
    expect(notices).toHaveLength(1);
  });

  it("同一轮在重连快照重放时不重复告知", async () => {
    const notices: string[] = [];
    let calls = 0;
    const channel = new SessionStatusChannel({
      request: async () => {
        calls += 1;
        return calls === 1
          ? responseOf([
            { type: "sessions_snapshot", sessions: [item()] },
            { type: "session_status", session: item({
              status_revision: 2, unread_position: "reply-1", last_terminal_state: "completed",
            }) },
          ])
          : responseOf([
            { type: "sessions_snapshot", sessions: [item({
              status_revision: 2, unread_position: "reply-1", last_terminal_state: "completed",
            })] },
          ]);
      },
      emit: () => {},
      notify: (notice) => notices.push(notice.session_id),
      activeSessionId: () => null,
      delaysMs: [5],
    });
    channel.start();
    await waitFor(() => calls >= 2);
    channel.stop();
    expect(notices).toHaveLength(1);
  });

  it("断线后独立重连（不依赖焦点订阅预算）", async () => {
    let calls = 0;
    const channel = new SessionStatusChannel({
      request: async () => {
        calls += 1;
        return responseOf([{ type: "sessions_snapshot", sessions: [item()] }]);
      },
      emit: () => {},
      notify: () => {},
      activeSessionId: () => null,
      delaysMs: [5],
    });
    channel.start();
    await waitFor(() => calls >= 3);
    channel.stop();
  });
});