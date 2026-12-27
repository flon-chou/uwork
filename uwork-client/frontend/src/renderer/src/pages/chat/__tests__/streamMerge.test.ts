/** 生产归并不变量（替代已删除的影子归约器测试）：只对真实生产归并做断言。

覆盖：权限块结算单一权威、轮终态不被迟到事件覆盖、终态收口停止流式、
工具错误后模型继续回复不得判失败、准入拒绝优先、等待与断线不改领域终态、
安全 CUSTOM 落 notice、未知 CUSTOM 丢弃。
*/

import { describe, expect, it } from "vitest";
import type { StreamEnvelope } from "../../../../../shared/chat-events";
import {
  applyMessageEnvelope, applyStreamEnvelope, emptyStreamState, permissionStateFromToolResult,
} from "../UWorkChatProvider";
import type { ChatMessage } from "../UWorkChatProvider";

function envelope(seq: number, event: StreamEnvelope["event"]): StreamEnvelope {
  return { stream_id: "s1", seq, event_id: `e-${seq}`, session_id: "s-1", event };
}

function assistant(lifecycle = "running"): ChatMessage {
  return {
    schema_version: 1, message_id: "r1", reply_id: "r1", role: "assistant",
    lifecycle, blocks: [], transport: "connected",
  };
}

const permissionEvent = (requestId: string, toolCallId: string): StreamEnvelope["event"] => ({
  type: "CUSTOM:chat_permission_request", reply_id: "r1",
  permission_request_id: requestId, tool_call_id: toolCallId, request_digest: `d-${requestId}`,
  title: "读取文件", summary: "读取附件", risk: "低", scope: "本次",
} as StreamEnvelope["event"]);

const permissionStateOf = (message: ChatMessage, toolCallId: string): string => {
  const block = message.blocks.find(
    (item) => item.type === "permission" && item.tool_call_id === toolCallId,
  );
  return block?.type === "permission" ? block.state : "";
};

describe("权限块结算单一权威", () => {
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

  it("广播只转 submitting，工具结果证据才结算（applied 必须有证据）", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, permissionEvent("p1", "t1")));
    expect(message.lifecycle).toBe("awaiting_permission");
    message = applyMessageEnvelope(message, envelope(2, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"],
    } as StreamEnvelope["event"]));
    expect(permissionStateOf(message, "t1")).toBe("submitting");
    message = applyMessageEnvelope(message, envelope(3, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      tool_call_id: "t1", state: "error", summary: "失败",
    } as StreamEnvelope["event"]));
    expect(permissionStateOf(message, "t1")).toBe("allowed");
  });

  it("USER_CONFIRM_RESULT 只按 tool_call_ids 精确翻转；仍有待决块时保持等待", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, permissionEvent("p1", "t1")));
    message = applyMessageEnvelope(message, envelope(2, permissionEvent("p2", "t2")));
    message = applyMessageEnvelope(message, envelope(3, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t1"],
    } as StreamEnvelope["event"]));
    expect(permissionStateOf(message, "t1")).toBe("submitting");
    expect(permissionStateOf(message, "t2")).toBe("pending");
    expect(message.lifecycle).toBe("awaiting_permission");
    message = applyMessageEnvelope(message, envelope(4, {
      type: "USER_CONFIRM_RESULT", reply_id: "r1", tool_call_ids: ["t2"],
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("running");
  });
});

describe("轮终态权威（W7）", () => {
  it("工具报错后模型继续并回复：轮不得判失败，工具行保留真实 error", () => {
    let message = assistant();
    message = applyMessageEnvelope(message, envelope(1, {
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "Write",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(2, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      tool_call_id: "t1", state: "error", summary: "工具执行失败",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(3, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "我换个办法",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(4, {
      type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
    } as StreamEnvelope["event"]));

    expect(message.lifecycle).toBe("completed");
    const tool = message.blocks.find((block) => block.type === "tool");
    expect(tool?.type === "tool" && tool.state).toBe("error"); // 非致命错误只标记该行
  });

  it("终态收口停止流式：轮结束后不得再有生成中/思考中", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "TEXT_BLOCK_DELTA", reply_id: "r1", block_id: "b1", delta: "半句",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(2, {
      type: "THINKING_BLOCK_DELTA", reply_id: "r1", block_id: "t1", delta: "想一想",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(3, {
      type: "REPLY_END", reply_id: "r1", finished_reason: "completed",
    } as StreamEnvelope["event"]));
    const text = message.blocks.find((block) => block.type === "text");
    const thinking = message.blocks.find((block) => block.type === "thinking");
    expect(text?.type === "text" && text.stream_state).toBe("done");
    expect(thinking?.type === "thinking" && thinking.stream_state).toBe("done");
  });

  it("迟到 pending/等待事件不覆盖已落定的 reply 终态，块仍按真实结果更新", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "REPLY_END", reply_id: "r1", finished_reason: "error",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("error");

    message = applyMessageEnvelope(message, envelope(2, permissionEvent("p1", "t1")));
    expect(message.lifecycle).toBe("error"); // 不被迟到等待覆盖
    message = applyMessageEnvelope(message, envelope(3, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r1",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("error");
    expect(message.terminal?.finished_reason).toBe("error");

    // 迟到工具结果仍归并进块（真实结果不丢），但不改轮终态
    message = applyMessageEnvelope(message, envelope(4, {
      type: "TOOL_CALL_START", reply_id: "r1", tool_call_id: "t1", tool_call_name: "Write",
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(5, {
      type: "CUSTOM:chat_tool_result_summary", reply_id: "r1",
      tool_call_id: "t1", state: "success", summary: "完成",
    } as StreamEnvelope["event"]));
    const tool = message.blocks.find((block) => block.type === "tool");
    expect(tool?.type === "tool" && tool.state).toBe("success");
    expect(message.lifecycle).toBe("error");
  });

  it("admission_rejected 终态优先：后续通用 error 不覆盖", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "CUSTOM:chat_admission_rejected", reply_id: "r1",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("admission_rejected");
    message = applyMessageEnvelope(message, envelope(2, {
      type: "error", reply_id: "r1", code: "UPSTREAM",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("admission_rejected");
  });

  it("admission_rejected 携带业务码时落终态停止原因", () => {
    const message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "CUSTOM:chat_admission_rejected", reply_id: "r1",
      value: { code: "BILLING_CONCURRENCY_LIMIT", detail: "并发名额已满" },
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("admission_rejected");
    expect(message.terminal).toEqual({
      finished_reason: "error", stop_reason: "BILLING_CONCURRENCY_LIMIT",
    });
  });

  it("exceed_max_iters 映射 stopped 而非 error", () => {
    const message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "EXCEED_MAX_ITERS", reply_id: "r1",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("stopped");
    expect(message.terminal?.finished_reason).toBe("exceed_max_iters");
  });
});

describe("等待、断线与安全 CUSTOM", () => {
  it("chat_awaiting_external 映射 awaiting_external_result", () => {
    const message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "CUSTOM:chat_awaiting_external", reply_id: "r1",
    } as StreamEnvelope["event"]));
    expect(message.lifecycle).toBe("awaiting_external_result");
  });

  it("TRANSPORT_ERROR 只改传输态，不改领域终态", () => {
    let state = emptyStreamState();
    state = { ...state, messages: [{ id: "r1", status: "success", message: assistant("completed") }] };
    const next = applyStreamEnvelope(state, envelope(1, {
      type: "TRANSPORT_ERROR", message: "连接中断",
    } as StreamEnvelope["event"]));
    expect(next.transport).toBe("offline");
    expect(next.messages[0]?.message.lifecycle).toBe("completed");
  });

  it("安全 CUSTOM 落 notice 块，未知 CUSTOM 丢弃且不外泄载荷", () => {
    let message = applyMessageEnvelope(assistant(), envelope(1, {
      type: "CUSTOM:billing_stopped", reply_id: "r1",
      value: { reason: "credit_exhausted" },
    } as StreamEnvelope["event"]));
    message = applyMessageEnvelope(message, envelope(2, {
      type: "CUSTOM:totally_unknown", reply_id: "r1", value: { secret: "payload" },
    } as StreamEnvelope["event"]));
    const notices = message.blocks.filter((block) => block.type === "notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ type: "notice", level: "warning" });
    expect(JSON.stringify(message.blocks)).not.toContain("secret");
  });
});
