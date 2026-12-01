// deriveRounds 轮结构聚合（2026-12-01 整改轮；设计 §5.3）。
// 一轮＝[thinking…][text…][tool…]；切轮＝tool_result 批次后首个 thinking/text；
// 含工具轮 text＝中间回复入组；无工具末轮 text＝最终回复平铺；运行中随块到达自然演进。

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

describe("deriveRounds", () => {
  it("含工具轮：thinking/text/tool 入组，中间回复与最终回复分离", () => {
    const final = text("最终回复");
    const segments = deriveRounds([think(), text("中间回复"), text("再补一句"), tool("success"), final]);
    expect(segments).toHaveLength(2);
    const [round, flat] = segments;
    expect(round.kind).toBe("round");
    if (round.kind !== "round") return;
    expect(round.round.steps.map((step) => step.kind)).toEqual(["thinking", "text", "text", "tool"]);
    expect(round.round.toolCount).toBe(1);
    expect(flat).toEqual({ kind: "flat", block: final });
  });

  it("切轮：tool_result 批次后的首个 thinking/text 开新轮", () => {
    const segments = deriveRounds([
      think(), text("第一轮中间"), tool("success"),
      think(), text("第二轮中间"), tool("error"),
      text("最终回复"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "round", "flat"]);
    if (segments[0].kind === "round") expect(segments[0].round.failedToolCount).toBe(0);
    if (segments[1].kind === "round") {
      expect(segments[1].round.toolCount).toBe(1);
      expect(segments[1].round.failedToolCount).toBe(1);
    }
  });

  it("工具尚未返回结果（running）不切轮：后续 text 仍入当前组", () => {
    const segments = deriveRounds([text("中间回复"), tool("running"), text("继续")]);
    expect(segments).toHaveLength(1);
    if (segments[0].kind === "round") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["text", "tool", "text"]);
    }
  });

  it("纯思考轮成组（toolCount=0），无工具 text 平铺", () => {
    const segments = deriveRounds([think("分析"), text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "flat"]);
    if (segments[0].kind === "round") expect(segments[0].round.toolCount).toBe(0);
  });

  it("仅文本消息全部平铺；运行中 text 先平铺、tool 到达后降级入组", () => {
    expect(deriveRounds([text("a"), text("b")]).every((segment) => segment.kind === "flat")).toBe(true);
    const withTool = deriveRounds([text("a"), tool("running")]);
    expect(withTool[0].kind).toBe("round");
    if (withTool[0].kind === "round") {
      expect(withTool[0].round.steps[0].kind).toBe("text"); // 运行中出现 tool_call 后降级入组
    }
  });

  it("非聚合块（notice/permission/terminal）截断当前轮并原位平铺", () => {
    const notice = { type: "notice", id: "n1", level: "warning", text: "提醒" } as ChatBlock;
    const segments = deriveRounds([think(), tool("success"), notice, text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "flat", "flat"]);
  });
});
