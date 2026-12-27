/** 轮记录归并的终态事实不回退（B1；§5.2/§8.17.1）。 */
import { describe, expect, it } from "vitest";
import { mergeMonitorRounds } from "../useActiveChat";
import type { MonitorRound } from "../../../../../shared/chat-capabilities";

function round(overrides: Partial<MonitorRound> = {}): MonitorRound {
  return {
    session_id: "s-1", reply_id: "r-1", local_version: 1, run_state: "running",
    finished_reason: "", stop_reason: null, worked_ms: 0, segment_started_at: null,
    terminal_at: null, monitor: null, ...overrides,
  };
}

describe("mergeMonitorRounds", () => {
  it("已有真实结束时间不被同版本或更新版本的 null 覆盖", () => {
    const settled = round({ local_version: 5, run_state: "terminal", terminal_at: "2026-12-09T03:00:00+08:00" });
    expect(mergeMonitorRounds([settled], [round({ local_version: 5 })])[0]?.terminal_at)
      .toBe("2026-12-09T03:00:00+08:00");
    expect(mergeMonitorRounds([settled], [round({ local_version: 9 })])[0]?.terminal_at)
      .toBe("2026-12-09T03:00:00+08:00");
  });

  it("更新的真实结束时间照常覆盖（终态事实可前进）", () => {
    const first = round({ local_version: 5, terminal_at: "2026-12-09T03:00:00+08:00" });
    const next = round({ local_version: 6, terminal_at: "2026-12-09T03:05:00+08:00" });
    expect(mergeMonitorRounds([first], [next])[0]?.terminal_at).toBe("2026-12-09T03:05:00+08:00");
  });

  it("低版本不回退整条记录", () => {
    const current = round({ local_version: 9, worked_ms: 900, terminal_at: "2026-12-09T03:00:00+08:00" });
    const stale = round({ local_version: 3, worked_ms: 100 });
    expect(mergeMonitorRounds([current], [stale])[0]).toEqual(current);
  });

  it("无历史记录时按来件落库（null 保持 null，不伪造结束时间）", () => {
    expect(mergeMonitorRounds([], [round({ local_version: 2 })])[0]?.terminal_at).toBeNull();
  });
});

import { attachMonitorProviderErrors } from "../useActiveChat";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { ChatMessage } from "../UWorkChatProvider";

function assistantInfo(message: Partial<ChatMessage> = {}): MessageInfo<ChatMessage> {
  return {
    id: String(message.message_id ?? "r-1"),
    message: {
      schema_version: 1,
      message_id: "r-1",
      reply_id: "r-1",
      role: "assistant",
      lifecycle: "error",
      terminal: { finished_reason: "error" },
      blocks: [],
      transport: "connected",
      ...message,
    },
    status: "success",
  };
}

describe("attachMonitorProviderErrors（轮记录终态回填）", () => {
  it("本地 admission_rejected 轮覆盖官方 error 消息的生命周期与停止原因", () => {
    const info = assistantInfo();
    const rounds = [round({
      reply_id: "r-1", run_state: "admission_rejected",
      stop_reason: "BILLING_CONCURRENCY_LIMIT", terminal_at: "2026-12-27T02:03:15+08:00",
    })];
    const [next] = attachMonitorProviderErrors([info], rounds);
    expect(next?.message.lifecycle).toBe("admission_rejected");
    expect(next?.message.terminal).toEqual({
      finished_reason: "error", stop_reason: "BILLING_CONCURRENCY_LIMIT",
    });
  });

  it("非拒绝轮保持原消息不变", () => {
    const info = assistantInfo();
    const rounds = [round({ reply_id: "r-1", run_state: "terminal", stop_reason: "error" })];
    const out = attachMonitorProviderErrors([info], rounds);
    expect(out[0]).toBe(info);
    expect(out[0]?.message.lifecycle).toBe("error");
  });
});
