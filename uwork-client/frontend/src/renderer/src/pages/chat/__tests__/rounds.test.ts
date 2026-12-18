// deriveRounds 分段聚合（2026-12-02 七轮反馈：参考 WorkDeck 分段折叠；设计 §5.3）。
// 连续 thinking/tool 游程＝一个过程组（thinking 为组内行）；text 叙事独立成段并断组；
// 已决 HITL 回执独立成段（不归组）；notice/terminal/附件等非过程块 flat 常显。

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
const permission = (state = "pending"): ChatBlock => ({
  type: "permission", id: `pm-${++seq}`, tool_call_id: `tc-${seq}`,
  permission_request_id: `pr-${seq}`, title: "执行命令", summary: "执行命令（已脱敏）",
  risk: "低", scope: "本次", request_digest: "d", state,
});
const ask = (state: "pending" | "answered" = "pending"): ChatBlock => ({
  type: "ask", id: `ak-${++seq}`, tool_call_id: `tc-${seq}`,
  questions: [{ question: "选哪个？", header: "方案", context: null, options: [], multi_select: false }],
  state,
});
const notice = { type: "notice", id: "n1", level: "warning", text: "提醒" } as ChatBlock;

describe("deriveRounds", () => {
  it("连续 thinking/tool 游程合成一个过程组（thinking 为组内行，不独立成段）", () => {
    const segments = deriveRounds([think(), tool("success")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group"]);
    const group = segments[0];
    if (group.kind !== "group") return;
    expect(group.round.steps.map((step) => step.kind)).toEqual(["thinking", "tool"]);
    expect(group.round.lastKind).toBe("tool");
  });

  it("text 叙事独立成段并断组：组—叙事—组三段", () => {
    const final = text("最终回复");
    const segments = deriveRounds([think(), text("中间回复"), tool("success"), final]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "text", "group", "text"]);
    expect(segments[3]).toEqual({ kind: "text", block: final });
  });

  it("组内计数只算已结算往返：success/error/interrupted 计执行，error 计失败，运行中不计", () => {
    const segments = deriveRounds([
      think(), tool("success"), tool("error"), tool("interrupted"), tool("running"),
    ]);
    const group = segments[0];
    if (group.kind !== "group") return;
    expect(group.round.executed).toBe(3);
    expect(group.round.failed).toBe(1);
  });

  it("被拒工具计失败不计执行；中断计执行不计失败", () => {
    const segments = deriveRounds([tool("success"), tool("denied"), tool("interrupted")]);
    const group = segments[0];
    if (group.kind !== "group") return;
    expect(group.round.executed).toBe(2);
    expect(group.round.failed).toBe(1);
  });

  it("多轮时序保持：连续过程块合为一组，叙事断组，尾部文本游程独立成段", () => {
    const segments = deriveRounds([
      think(), tool("success"), tool("error"),
      think(), tool("success"),
      text("数据齐了"), text("最终回复"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "text", "text"]);
    if (segments[0].kind === "group") {
      expect(segments[0].round.steps.map((step) => step.kind)).toEqual([
        "thinking", "tool", "tool", "thinking", "tool",
      ]);
      expect(segments[0].round.executed).toBe(3);
      expect(segments[0].round.failed).toBe(1);
    }
  });

  it("挂起中的权限/问答不进链（交互面在发送框槽），已决回执独立成段不归组", () => {
    const pending = deriveRounds([tool("running"), permission("pending"), ask("pending"), text("等待中")]);
    expect(pending.map((segment) => segment.kind)).toEqual(["group", "text"]);
    if (pending[0].kind === "group") {
      expect(pending[0].round.steps.map((step) => step.kind)).toEqual(["tool"]);
    }
    const decided = deriveRounds([tool("success"), permission("allowed"), ask("answered"), text("最终")]);
    expect(decided.map((segment) => segment.kind)).toEqual(["group", "hitl", "hitl", "text"]);
    if (decided[1].kind === "hitl") expect(decided[1].block.type).toBe("permission");
    if (decided[2].kind === "hitl") expect(decided[2].block.type).toBe("ask");
  });

  it("notice 截断游程并原位平铺；其后最终回复继续成段", () => {
    const segments = deriveRounds([think(), tool("success"), notice, text("最终")]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "flat", "text"]);
    expect(segments[1]).toEqual({ kind: "flat", block: notice });
  });

  it("仅文本消息（无思考/工具）全部叙事段，不产生过程段", () => {
    expect(deriveRounds([text("a"), text("b")]).every((segment) => segment.kind === "text")).toBe(true);
  });

  it("组键取组内首块 id：帧推进不改键（段级显式开合不丢）", () => {
    const head = think("一");
    const first = deriveRounds([head, tool("success")]);
    const second = deriveRounds([head, tool("success"), tool("error")]);
    if (first[0].kind === "group" && second[0].kind === "group") {
      expect(second[0].round.key).toBe(first[0].round.key);
    }
  });
});

describe("deriveRounds 规划工具展示过滤（US-CLI-101）", () => {
  const taskTool = (title: string, state = "success"): ChatBlock => ({
    type: "tool", id: `task-${++seq}`, tool_call_id: `task-${seq}`,
    title, summary: `${title} · 参数`, state,
  });

  it("纯规划工具调用不产生过程组、空组或计数", () => {
    const segments = deriveRounds([
      taskTool("TaskCreate"), taskTool("TaskList"),
      taskTool("TaskGet", "running"), taskTool("TaskUpdate", "pending"),
    ]);
    expect(segments).toEqual([]);
  });

  it("混合组：规划工具的 error/denied 不计执行/失败，lastKind 取最后一个可见步骤", () => {
    const segments = deriveRounds([
      think(),
      taskTool("TaskCreate", "error"),
      tool("success"),
      taskTool("TaskUpdate", "denied"),
      text("最终"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "text"]);
    if (segments[0].kind !== "group") return;
    expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["thinking", "tool"]);
    expect(segments[0].round.executed).toBe(1);
    expect(segments[0].round.failed).toBe(0);
    expect(segments[0].round.lastKind).toBe("tool");

    const tailHidden = deriveRounds([think(), taskTool("TaskCreate", "running")]);
    if (tailHidden[0]?.kind !== "group") throw new Error("应产出过程组");
    expect(tailHidden[0].round.steps.map((step) => step.kind)).toEqual(["thinking"]);
    expect(tailHidden[0].round.lastKind).toBe("thinking");
  });

  it("仅按精确工具名过滤，不按 summary 或标题子串误杀其他工具", () => {
    const withTaskNameInSummary = deriveRounds([{
      type: "tool", id: "tc-visible", tool_call_id: "tc-visible",
      title: "读取文件", summary: "读取文件 · /workspace/TaskCreate.md", state: "success",
    }]);
    expect(withTaskNameInSummary.map((segment) => segment.kind)).toEqual(["group"]);
    const similar = deriveRounds([taskTool("TaskCreate 辅助工具")]);
    expect(similar.map((segment) => segment.kind)).toEqual(["group"]);
  });

  it("隐藏工具不打断可见过程游程，text 与已决 HITL 分段保持原样", () => {
    const segments = deriveRounds([
      tool("success"),
      taskTool("TaskCreate"),
      think(),
      taskTool("TaskUpdate", "error"),
      permission("allowed"),
      text("最终"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "hitl", "text"]);
    if (segments[0].kind !== "group") return;
    expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["tool", "thinking"]);
    expect(segments[0].round.executed).toBe(1);
    expect(segments[0].round.failed).toBe(0);
  });
});


describe("deriveRounds 子 Agent 卡片独立成段（US-CLI-100）", () => {
  const agentCreate = (name: string, state = "success"): ChatBlock => ({
    type: "tool", id: `sub-${++seq}`, tool_call_id: `sub-${seq}`,
    title: "子 Agent", summary: `子 Agent · ${name} · Explore`, state,
    subagent: { name, role: "Explore", task: `${name} 的任务` },
  } as ChatBlock);

  it("AgentCreate 切出 subagent 段并断组：不计入组已执行/失败/lastKind", () => {
    const segments = deriveRounds([
      think(), tool("success"), agentCreate("检索员"), tool("error"), text("最终"),
    ]);
    expect(segments.map((segment) => segment.kind)).toEqual(["group", "subagent", "group", "text"]);
    if (segments[0].kind !== "group" || segments[2].kind !== "group") return;
    expect(segments[0].round.steps.map((step) => step.kind)).toEqual(["thinking", "tool"]);
    expect(segments[0].round.executed).toBe(1);
    expect(segments[2].round.steps).toHaveLength(1);
    expect(segments[2].round.executed).toBe(1);
    expect(segments[2].round.failed).toBe(1);
  });

  it("仅 subagent 卡片（无可视工具组）也产生独立段；按 subagent 字段或「子 Agent」标题识别", () => {
    const titleOnly = { ...agentCreate("汇总员") } as Record<string, unknown>;
    delete titleOnly.subagent;
    const segments = deriveRounds([titleOnly as unknown as ChatBlock]);
    expect(segments.map((segment) => segment.kind)).toEqual(["subagent"]);
    const plain = deriveRounds([tool("success")]);
    expect(plain.map((segment) => segment.kind)).toEqual(["group"]);
  });
});
