// deriveRounds 轮结构聚合（2026-12-01 整改轮；四轮反馈改统一折叠；设计 §5.3）。
// 整个回复除尾部最终回复文本游程外，统一折进一个可展开执行链块；
// notice/terminal 等非聚合块截断链块并原位平铺。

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
  it("统一折叠：思考/中间回复/工具全部入链，仅尾部最终回复平铺", () => {
    const final = text("最终回复");
    const segments = deriveRounds([think(), text("中间回复"), tool("success"), final]);
    expect(segments).toHaveLength(2);
    const [chain, flat] = segments;
    expect(chain.kind).toBe("round");
    if (chain.kind !== "round") return;
    expect(chain.round.steps.map((step) => step.kind)).toEqual(["thinking", "text", "tool"]);
    expect(chain.round.toolCount).toBe(1);
    expect(flat).toEqual({ kind: "flat", block: final });
  });

  it("多轮时序保持：链内步骤按块序排布，尾部文本游程（含收尾句）平铺", () => {
    const segments = deriveRounds([
      think(), text("我来查一下"), tool("success"), tool("error"),
      think(), text("交叉核对"), tool("success"),
      text("数据齐了"), text("最终回复"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "flat", "flat"]);
    if (segments[0].kind === "round") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual([
        "thinking", "text", "tool", "tool", "thinking", "text", "tool",
      ]);
      expect(segments[0].round.toolCount).toBe(3);
      expect(segments[0].round.failedToolCount).toBe(1);
    }
    expect(segments[1].kind === "flat" && segments[1].block.type === "text").toBe(true);
    expect(segments[2].kind === "flat" && segments[2].block.type === "text").toBe(true);
  });

  it("权限请求随链聚合为组内行", () => {
    const segments = deriveRounds([tool("running"), permission("pending"), text("等待中")]);
    expect(segments).toHaveLength(2);
    if (segments[0].kind === "round") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["tool", "permission"]);
    }
    const decided = deriveRounds([tool("success"), permission("allowed"), text("最终")]);
    if (decided[0].kind === "round") {
      expect(decided[0].round.steps.map((step) => step.kind)).toEqual(["tool", "permission"]);
    }
  });

  it("notice 截断链块并原位平铺；其后最终回复继续平铺", () => {
    const segments = deriveRounds([think(), tool("success"), notice, text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "flat", "flat"]);
    if (segments[0].kind === "round") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["thinking", "tool"]);
    }
  });

  it("仅文本消息（无思考/工具/权限）全部平铺，不产生链块", () => {
    expect(deriveRounds([text("a"), text("b")]).every((segment) => segment.kind === "flat")).toBe(true);
  });

  it("纯思考＋最终回复：链块仅含思考（toolCount=0）", () => {
    const segments = deriveRounds([think("分析"), text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["round", "flat"]);
    if (segments[0].kind === "round") expect(segments[0].round.toolCount).toBe(0);
  });
});
