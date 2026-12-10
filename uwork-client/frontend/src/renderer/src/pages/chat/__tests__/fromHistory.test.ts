// Task 12 红测：fromHistory 输入已是 main 安全投影快照（chat-snapshot.ts SafeSnapshot 形），
// renderer 只做形状映射与 lifecycle 合并——不解析原始工具输入/结果。

import { describe, expect, it } from "vitest";
import { fromHistory, snapshotLifecycleOf } from "../fromHistory";

const SAFE_MESSAGE = {
  message_id: "a-official-1",
  role: "assistant",
  blocks: [
    { type: "text", id: "b-text", markdown: "**结论**", stream_state: "done" },
    { type: "thinking", id: "b-think", text: "先分析", stream_state: "done" },
    {
      type: "tool", id: "t1", tool_call_id: "t1", title: "读取文件",
      summary: "读取文件（含目标参数 1 项，已脱敏）", state: "success",
      result_summary: "工具执行成功（正文不投递）",
    },
    {
      type: "permission", id: "t2", tool_call_id: "t2", permission_request_id: "p-2",
      title: "写入文件", summary: "写入文件（已脱敏）", risk: "写入本地文件",
      scope: "当前会话工作区", request_digest: "digest-2", state: "pending", expires_at: null,
    },
    { type: "attachment", id: "attref_att-1", attachment_id: "att-1", name: "纪要.docx", size: 1024, mime: "docx", status: "attached" },
  ],
  client_message_id: "cmid-1",
};

describe("安全快照映射", () => {
  it("保留官方 ID 并映射全部安全块，不解析原始输入/结果", () => {
    const result = fromHistory({ messages: [SAFE_MESSAGE] });
    expect(result.messages).toHaveLength(1);
    const message = result.messages[0]?.message;
    expect(message?.message_id).toBe("a-official-1");
    expect(message?.reply_id).toBe("a-official-1");
    expect(message?.client_message_id).toBe("cmid-1");
    expect(message?.blocks.map((block) => block.type)).toEqual([
      "text", "thinking", "tool", "permission", "attachment",
    ]);
    expect(message?.blocks[3]).toMatchObject({
      type: "permission", permission_request_id: "p-2", request_digest: "digest-2", state: "pending",
    });
    expect(message?.blocks[4]).toMatchObject({ type: "attachment", attachment_id: "att-1", name: "纪要.docx" });
    const rendered = JSON.stringify(message?.blocks);
    expect(rendered).not.toContain("/Users/");
    expect(rendered).not.toContain("raw_input");
  });

  it("快照 lifecycle 与官方 status 合并映射到最新 assistant 消息", () => {
    for (const [lifecycle, expected] of [
      ["waiting_admission", "waiting_admission"],
      ["admission_rejected", "admission_rejected"],
      ["awaiting_external_result", "awaiting_external_result"],
      ["running", "running"],
    ] as const) {
      const result = fromHistory({
        messages: [
          { message_id: "a-0", role: "assistant", blocks: [] },
          { ...SAFE_MESSAGE, message_id: "a-1" },
          { message_id: "u-1", role: "user", blocks: [{ type: "text", id: "ub", markdown: "问", stream_state: "done" }] },
        ],
        lifecycle,
      });
      const last = result.messages[1]?.message;
      expect(last?.lifecycle).toBe(expected);
      expect(result.messages[2]?.message.lifecycle).toBe("completed");
    }
  });

  it("current_round.state 优先于官方 status（waiting_admission/admission_rejected）", () => {
    expect(snapshotLifecycleOf({ status: "running", current_round: { state: "waiting_admission" } })).toBe("waiting_admission");
    expect(snapshotLifecycleOf({ status: "idle", current_round: { state: "admission_rejected" } })).toBe("admission_rejected");
    expect(snapshotLifecycleOf({ status: "running", current_round: { state: "syncing" } })).toBe("running");
    expect(snapshotLifecycleOf({ status: "awaiting_permission" })).toBe("awaiting_permission");
    expect(snapshotLifecycleOf({ status: "awaiting_external_result" })).toBe("awaiting_external_result");
    expect(snapshotLifecycleOf({ status: "idle" })).toBe("completed");
  });

  it("历史 ask 只有 success 映射 answered；error/denied/interrupted 保真；answers 只留白名单", () => {
    for (const [state, expected] of [
      ["answered", "answered"], ["error", "error"], ["denied", "denied"], ["interrupted", "interrupted"],
    ] as const) {
      const result = fromHistory({ messages: [{
        message_id: "a-ask", role: "assistant",
        blocks: [{
          type: "ask", id: "t9", tool_call_id: "t9", state,
          questions: [{ question: "选哪个方案？", header: "方案", context: null,
            options: [{ label: "A", description: "方案A" }], multi_select: false }],
          answers: [{ question: "选哪个方案？", selected: ["A"], other: null, secret: "drop" }],
        }],
      }] });
      const block = result.messages[0]?.message.blocks[0];
      expect(block).toMatchObject({
        type: "ask", state: expected,
        answers: [{ question: "选哪个方案？", selected: ["A"], other: null }],
      });
      expect(JSON.stringify(block)).not.toContain("drop");
    }
  });

  it("未知块降为不支持的弱提示且不外发原始报文", () => {
    const result = fromHistory({
      messages: [{ message_id: "a-2", role: "assistant", blocks: [{ type: "future_block", id: "x", secret: true }] }],
    });
    const block = result.messages[0]?.message.blocks[0];
    expect(block).toMatchObject({ type: "notice", level: "warning", text: "暂不支持的内容" });
    expect(JSON.stringify(result.messages[0]?.message.blocks)).not.toContain("secret");
  });

  it("editing 视图只回安全元数据，不渲染部分历史", () => {
    const result = fromHistory({
      editing: true,
      active_edit: { client_message_id: "c-9", target_message_id: "u-1", status: "dispatching" },
      messages: [{ ...SAFE_MESSAGE, message_id: "a-partial" }],
    });
    expect(result.editing).toBe(true);
    expect(result.activeEdit).toEqual({ client_message_id: "c-9", target_message_id: "u-1", status: "dispatching" });
    expect(result.messages).toEqual([]); // editing：部分历史不渲染
  });

  it("history 分页透传 has_more 与游标", () => {
    const result = fromHistory({ messages: [SAFE_MESSAGE], event_cursor: "cur-1", has_more: true });
    expect(result.hasMore).toBe(true);
    expect(result.cursor).toBe("cur-1");
  });

  it("官方消息 finished_reason=error 映射 error 终态并带终态弱化文字来源", () => {
    const result = fromHistory({ messages: [{ ...SAFE_MESSAGE, finished_reason: "error" }], lifecycle: "completed" });
    const message = result.messages[0]?.message;
    expect(message?.lifecycle).toBe("error");
    expect(message?.terminal).toEqual({ finished_reason: "error" });
  });
});
