// Task 12 红测（计划 §14 Step1 两支形状保留）：页面归约器 applyStreamEnvelope 的
// 块归并不变量、seq 去重、旧 stream_id 丢弃、HITL/准入/外部等待与传输语义。

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeStreamEvent, type StreamEnvelope } from "../../../../../shared/chat-events";
import { initialChatState, applyStreamEnvelope, permissionStateFromToolResult } from "../reduce";
import { applyMessageEnvelope } from "../UWorkChatProvider";
import type { ChatMessage } from "../UWorkChatProvider";

function envelope(streamId: string, seq: number, type: string): StreamEnvelope {
  return { stream_id: streamId, seq, event_id: `e-${streamId}-${seq}`, session_id: "s-1", event: { type } as StreamEnvelope["event"] };
}

function withEvent(streamId: string, seq: number, event: StreamEnvelope["event"]): StreamEnvelope {
  return { ...envelope(streamId, seq, event.type), event };
}

describe("块归并不变量（计划 Step1 红测形状）", () => {
  it("same reply start does not clear accumulated blocks", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const delta = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "hello",
    }));
    const resumed = applyStreamEnvelope(delta, withEvent("s1", 3, { type: "REPLY_START", reply_id: "r1" }));

    expect(resumed.items[0].blocks).toEqual([
      { type: "text", id: "b1", markdown: "hello", stream_state: "streaming" },
    ]);
  });

  it("decision broadcast stays submitting until tool result proves applied", () => {
    const pending = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "CUSTOM:chat_permission_request", reply_id: "r1",
      value: {
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取附件", risk: "低", scope: "本次",
      },
    }));
    const broadcast = applyStreamEnvelope(pending, withEvent("s1", 2, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"],
    }));
    const applied = applyStreamEnvelope(broadcast, withEvent("s1", 3, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      value: { tool_call_id: "t1", state: "success", summary: "已完成" },
    }));

    expect(broadcast.items[0].blocks.find((block) => block.type === "permission")?.state).toBe("submitting");
    expect(applied.items[0].blocks.find((block) => block.type === "permission")?.state).toBe("allowed");
  });
});

describe("权限块结算单一权威（D5）", () => {
  it("工具结果状态映射唯一实现：error/interrupted 必结算，未知状态不结算", () => {
    expect(permissionStateFromToolResult("success")).toBe("allowed");
    expect(permissionStateFromToolResult("error")).toBe("allowed");
    expect(permissionStateFromToolResult("running")).toBe("allowed");
    expect(permissionStateFromToolResult("finished")).toBe("allowed");
    expect(permissionStateFromToolResult("denied")).toBe("rejected");
    expect(permissionStateFromToolResult("interrupted")).toBe("interrupted");
    expect(permissionStateFromToolResult("unknown_state")).toBeNull();
    expect(permissionStateFromToolResult("")).toBeNull();
  });

  it("Provider 与 reduce 对同一事件序列产出同态权限块", () => {
    const permissionStateOf = (blocks: Array<{ type: string; state?: string }>): string => {
      const block = blocks.find((item) => item.type === "permission");
      return block?.state ?? "";
    };
    const events: StreamEnvelope["event"][] = [
      { type: "CUSTOM:chat_permission_request", reply_id: "r1", permission_request_id: "p1",
        tool_call_id: "t1", request_digest: "d1", title: "读取文件" },
      { type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"] },
      { type: "CUSTOM:chat_tool_result_summary", reply_id: "r1", tool_call_id: "t1", state: "error" },
    ];
    let reduceState = initialChatState;
    events.forEach((event, index) => {
      reduceState = applyStreamEnvelope(reduceState, withEvent("s1", index + 1, event));
    });
    const reduced = reduceState.items[0];
    expect(permissionStateOf(reduced?.blocks ?? [])).toBe("allowed");

    let providerMessage: ChatMessage = {
      schema_version: 1, message_id: "r1", reply_id: "r1", role: "assistant",
      lifecycle: "running", blocks: [], transport: "connected",
    };
    events.forEach((event, index) => {
      providerMessage = applyMessageEnvelope(providerMessage, withEvent("s1", index + 1, event));
    });
    expect(permissionStateOf(providerMessage.blocks)).toBe(permissionStateOf(reduced?.blocks ?? []));
    expect(providerMessage.lifecycle).toBe(reduced?.lifecycle);
  });

  it("USER_CONFIRM_RESULT 只按 tool_call_ids 精确翻转 pending→submitting，未提交块保持可操作", () => {
    const two = applyStreamEnvelope(
      applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        value: { permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1" },
      })),
      withEvent("s1", 2, {
        type: "CUSTOM:chat_permission_request", reply_id: "r1",
        value: { permission_request_id: "p2", tool_call_id: "t2", request_digest: "d2" },
      }),
    );
    const flipped = applyStreamEnvelope(two, withEvent("s1", 3, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"],
    }));
    const states = flipped.items[0].blocks
      .filter((block) => block.type === "permission")
      .map((block) => (block.type === "permission" ? [block.tool_call_id, block.state] : []));
    expect(states).toEqual([["t1", "submitting"], ["t2", "pending"]]);
    // 仍有待决块：轮保持等待用户（与运行时归并同口径）
    expect(flipped.items[0].lifecycle).toBe("awaiting_permission");
    const allSubmitted = applyStreamEnvelope(flipped, withEvent("s1", 4, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t2"],
    }));
    expect(allSubmitted.items[0].lifecycle).toBe("running");
  });
});

describe("权限恢复续流（复审 P2-4）", () => {
  it("TEXT_BLOCK_DELTA 命中已收口块时拨回 streaming 且正文续接", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const delta = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "前半",
    }));
    const ended = applyStreamEnvelope(delta, withEvent("s1", 3, {
      type: "TEXT_BLOCK_END", reply_id: "r1", block_id: "b1",
    }));
    expect(ended.items[0].blocks[0]).toMatchObject({ type: "text", stream_state: "done" });
    // 权限恢复后模型继续输出：DELTA 到达即块重新在流式接收，流式指示应恢复
    const resumed = applyStreamEnvelope(ended, withEvent("s1", 4, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "续流",
    }));
    expect(resumed.items[0].blocks[0]).toMatchObject({ type: "text", markdown: "前半续流", stream_state: "streaming" });
  });
});

describe("事件身份：seq 去重与旧 stream_id 丢弃", () => {
  it("同一 (stream_id,seq) 重复信封不二次归并", () => {
    const first = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "a",
    }));
    const replayed = applyStreamEnvelope(first, withEvent("s1", 1, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "a",
    }));
    expect(replayed.items[0].blocks[0]).toMatchObject({ type: "text", markdown: "a" });
  });

  it("已挂流后其他 stream_id 的信封全部丢弃（切换/重连后的旧代际）", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const stale = applyStreamEnvelope(started, withEvent("s0", 9, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b0", delta: "旧代际",
    }));
    expect(stale.items[0].blocks).toEqual([]);
    expect(stale.transport).toBe(started.transport);
  });
});

describe("HITL 与流控语义", () => {
  it("chat_permission_request 使流式 text 块 hasNextChunk 停止并转入等待权限", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const streaming = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "生成中",
    }));
    const paused = applyStreamEnvelope(streaming, withEvent("s1", 3, {
      type: "CUSTOM:chat_permission_request", reply_id: "r1",
      value: {
        permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1",
        title: "读取文件", summary: "读取附件", risk: "低", scope: "本次",
      },
    }));
    const text = paused.items[0].blocks.find((block) => block.type === "text");
    expect(text?.stream_state).toBe("done"); // hasNextChunk=false（渲染层由块状态派生）
    expect(paused.items[0].lifecycle).toBe("awaiting_permission");
    const permission = paused.items[0].blocks.find((block) => block.type === "permission");
    expect(permission).toMatchObject({
      type: "permission", permission_request_id: "p1", tool_call_id: "t1", state: "pending",
    });
  });

  it("denied 工具结果把 submitting 权限转为 rejected，success 转为 allowed", () => {
    const pending = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "CUSTOM:chat_permission_request", reply_id: "r1",
      value: { permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1" },
    }));
    const submitted = applyStreamEnvelope(pending, withEvent("s1", 2, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"],
    }));
    const denied = applyStreamEnvelope(submitted, withEvent("s1", 3, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      value: { tool_call_id: "t1", state: "denied", summary: "已拒绝" },
    }));
    expect(denied.items[0].blocks.find((block) => block.type === "permission")?.state).toBe("rejected");
  });

  it("终态事件收口流式块并把未决权限转 interrupted", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const pending = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "CUSTOM:chat_permission_request", reply_id: "r1",
      value: { permission_request_id: "p1", tool_call_id: "t1", request_digest: "d1" },
    }));
    const interrupted = applyStreamEnvelope(pending, withEvent("s1", 3, {
      type: "USER_INTERRUPT", reply_id: "r1",
    }));
    expect(interrupted.items[0].lifecycle).toBe("interrupted");
    expect(interrupted.items[0].terminal).toMatchObject({ finished_reason: "interrupted" });
    expect(interrupted.items[0].blocks.find((block) => block.type === "permission")?.state).toBe("interrupted");
    expect(interrupted.items[0].blocks.every((block) => block.type !== "text")).toBe(true);
  });

  it("exceed_max_iters 映射 stopped 而非 error", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const stopped = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "EXCEED_MAX_ITERS", reply_id: "r1",
    }));
    expect(stopped.items[0].lifecycle).toBe("stopped");
    expect(stopped.items[0].terminal?.finished_reason).toBe("exceed_max_iters");
  });
});

describe("准入与外部等待", () => {
  it("admission_rejected 终态优先：后续通用 error 不覆盖", () => {
    const rejected = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "CUSTOM:chat_admission_rejected", reply_id: "r1",
      value: { code: "BILLING_CONCURRENCY_LIMIT" },
    }));
    const errored = applyStreamEnvelope(rejected, withEvent("s1", 2, {
      type: "error", reply_id: "r1", message: "上游失败",
    }));
    expect(rejected.items[0].lifecycle).toBe("admission_rejected");
    expect(errored.items[0].lifecycle).toBe("admission_rejected");
    expect(errored.items[0].terminal?.finished_reason).toBe("admission_rejected");
  });

  it("chat_admission_unknown → error 且 billing 停留在 syncing，不提示无费用", () => {
    const unknown = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "CUSTOM:chat_admission_unknown", reply_id: "r1",
      value: { reason: "预检网络超时" },
    }));
    expect(unknown.items[0].lifecycle).toBe("error");
    expect(unknown.billingSyncing).toBe(true);
    const rendered = JSON.stringify(unknown.items[0].blocks);
    expect(rendered).not.toContain("无费用");
    expect(rendered).toContain("核对");
  });

  it("CUSTOM:chat_awaiting_external 映射 awaiting_external_result", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const waiting = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r1",
    }));
    expect(waiting.items[0].lifecycle).toBe("awaiting_external_result");
  });

  it("TRANSPORT_ERROR 只改传输态，不改领域终态", () => {
    const done = applyStreamEnvelope(initialChatState, withEvent("s1", 1, {
      type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
    }));
    const offline = applyStreamEnvelope(done, withEvent("s1", 2, { type: "TRANSPORT_ERROR", message: "连接中断" }));
    expect(offline.transport).toBe("offline");
    expect(offline.items[0].lifecycle).toBe("completed");
  });
});

describe("既有安全 CUSTOM 保留与原始载荷防线", () => {
  it("billing_stopped 等安全 CUSTOM 落 notice 块，未知 CUSTOM 丢弃", () => {
    const started = applyStreamEnvelope(initialChatState, withEvent("s1", 1, { type: "REPLY_START", reply_id: "r1" }));
    const stopped = applyStreamEnvelope(started, withEvent("s1", 2, {
      type: "CUSTOM:billing_stopped", reply_id: "r1",
      value: { reason: "credit_exhausted" },
    }));
    const unknown = applyStreamEnvelope(stopped, withEvent("s1", 3, {
      type: "CUSTOM:totally_unknown", reply_id: "r1",
      value: { secret: "payload" },
    }));
    const notices = unknown.items[0].blocks.filter((block) => block.type === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "notice", level: "warning" });
    expect(JSON.stringify(unknown.items[0].blocks)).not.toContain("secret");
  });
});

// 内部边界一致性（由 pages/__tests__/chatEventBoundary.test.ts 迁入）：真实内核帧逐帧
// 归一后可被渲染归约器消费，且原始工具输入/结果正文不进入消息模型。
const fixture = readFileSync(
  path.join(__dirname, "../../../../../main/__tests__/fixtures/official-stream-frames.sse"),
  "utf8",
);

describe("真实内核帧边界", () => {
  it("fixture 逐帧归一归并产出文本/工具块且不外泄原始正文", () => {
    let state = initialChatState;
    for (const block of fixture.split("\n\n")) {
      const data = block.split("\n").find((line) => line.startsWith("data:"))?.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      const event = normalizeStreamEvent(JSON.parse(data));
      expect(event).not.toBeNull();
      expect(event).not.toHaveProperty("raw");
      state = applyStreamEnvelope(state, withEvent("s-fix", state.lastSeq + 1, event!));
    }
    const assistant = state.items[0];
    expect(assistant.lifecycle).toBe("completed");
    const blocks = assistant.blocks;
    expect(blocks.some((item) => item.type === "text" && item.markdown.includes("fixture"))).toBe(true);
    expect(blocks.some((item) => item.type === "tool" && item.title === "Read")).toBe(true);
    const rendered = JSON.stringify(blocks);
    expect(rendered).not.toContain("fixture-note.txt");
    expect(rendered).not.toContain("fixture tool content");
    expect(rendered).not.toContain("file_path");
  });
});
