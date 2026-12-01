// deriveRounds 分段聚合（2026-12-02 六轮反馈：参考 WorkDeck 分段折叠；设计 §5.3）。
// 连续 thinking 合并为思考行、连续 tool/permission/ask 合并为工具组；text 叙事独立成段；
// notice/terminal 等非过程块原位平铺。折叠态显隐由视图驱动（此处只验分段形状）。

import { describe, expect, it } from "vitest";
import { deriveRounds } from "../UWorkChatProvider";
import type { ChatBlock } from "../UWorkChatProvider";

let seq = 0;
const think = (text = "想"): ChatBlock => ({
  type: "thinking", id: `th-${++seq}`, text, stream_state: "done",
});
const text = (markdown = "正文"): ChatBlock => ({
  type: "text", id: `tx-${++seq}`, markdown, stream_state: "done",
});
const tool = (state = "success", extra: Partial<{ result_summary: string }> = {}): ChatBlock => ({
  type: "tool", id: `tc-${++seq}`, tool_call_id: `tc-${seq}`,
  title: "读取文件", summary: "读取文件 · /tmp/a.txt", state, ...extra,
});
const permission = (state = "allowed"): ChatBlock => ({
  type: "permission", id: `pm-${++seq}`, tool_call_id: `tc-${seq}`,
  permission_request_id: `pr-${seq}`, title: "执行命令", summary: "执行命令（已脱敏）",
  risk: "低", scope: "本次", request_digest: "d", state, expires_at: null,
});
const notice = { type: "notice", id: "n1", level: "warning", text: "提醒" } as ChatBlock;

describe("deriveRounds", () => {
  it("分段：思考行/叙事/工具组/尾部叙事各自成段（中间叙事不再折进工具组）", () => {
    const final = text("最终回复");
    const segments = deriveRounds([think(), text("中间回复"), tool("success"), final]);
    expect(segments.map((segment) => segment.kind)).toEqual(["thinking", "text", "tools", "text"]);
    const tools = segments[2];
    if (tools.kind !== "tools") return;
    expect(tools.round.steps.map((step) => step.kind)).toEqual(["tool"]);
    expect(tools.round.toolCount).toBe(1);
    expect(segments[3]).toEqual({ kind: "text", block: final });
  });

  it("多轮时序保持：思考/工具游程按块序切段，尾部文本游程独立成段", () => {
    const segments = deriveRounds([
      think(), text("我来查一下"), tool("success"), tool("error"),
      think(), text("交叉核对"), tool("success"),
      text("数据齐了"), text("最终回复"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual([
      "thinking", "text", "tools", "thinking", "text", "tools", "text", "text",
    ]);
    if (segments[2].kind === "tools") {
      expect(segments[2].round.steps.map((step) => step.kind)).toEqual(["tool", "tool"]);
      expect(segments[2].round.toolCount).toBe(2);
    }
    if (segments[5].kind === "tools") expect(segments[5].round.toolCount).toBe(1);
  });

  it("连续 thinking 合并为一个思考行；连续工具/权限合并为一个工具组", () => {
    const segments = deriveRounds([think("一"), think("二"), tool(), permission(), tool()]);
    expect(segments.map((segment) => segment.kind)).toEqual(["thinking", "tools"]);
    if (segments[0].kind === "thinking") expect(segments[0].blocks).toHaveLength(2);
    if (segments[1].kind === "tools") {
      expect(segments[1].round.steps.map((step) => step.kind)).toEqual(["tool", "permission", "tool"]);
      expect(segments[1].round.toolCount).toBe(2);
    }
  });

  it("权限请求随工具游程聚合为组内行", () => {
    const segments = deriveRounds([tool("running"), permission("pending"), text("等待中")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["tools", "text"]);
    if (segments[0].kind === "tools") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["tool", "permission"]);
    }
    const decided = deriveRounds([tool("success"), permission("allowed"), text("最终")]);
    if (decided[0].kind === "tools") {
      expect(decided[0].round.steps.map((step) => step.kind)).toEqual(["tool", "permission"]);
    }
  });

  it("notice 截断游程并原位平铺；其后最终回复继续成段", () => {
    const segments = deriveRounds([think(), tool("success"), notice, text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["thinking", "tools", "flat", "text"]);
    expect(segments[2]).toEqual({ kind: "flat", block: notice });
  });

  it("仅文本消息（无思考/工具/权限）全部叙事段，不产生过程段", () => {
    expect(deriveRounds([text("a"), text("b")]).every((segment) => segment.kind === "text")).toBe(true);
  });

  it("纯思考＋最终回复：思考行独立成段（无工具组）", () => {
    const segments = deriveRounds([think("分析"), text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["thinking", "text"]);
  });
});