/** 过程组行模型（设计 §5.2/§5.3）：行终态判定、真实结果保真与「结果未确认」静态呈现。

- 工具终态保留真实 success/error/denied/interrupted，不伪造；
- 轮已终态仍无结果证据的行＝静态「结果未确认」（禁转圈、禁伪造成功或中断）；
- 等待回答/确认/名额是等待：静态呈现、不转执行圈、不标失败；
- 已恢复的早期工具错误不算轮末失败。
*/

import type { ReactNode } from "react";
import {
  BulbOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  LoadingOutlined,
  MinusCircleOutlined,
} from "@ant-design/icons";
import type { RoundStepKind } from "../UWorkChatProvider";

/** 行块的最小形状（deriveRounds 保证组内行块仅 tool/thinking；字段均可选，行渲染只读这些键）。 */
export type RowBlock = {
  id?: string;
  type: string;
  state?: string;
  title?: string;
  summary?: string;
  result_summary?: string;
  result_text?: string;
  text?: string;
  stream_state?: string;
  questions?: Array<{ header?: unknown; question?: unknown }>;
  answers?: Array<{ question?: unknown; selected?: unknown; other?: unknown }>;
  tool_call_id?: string;
  permission_request_id?: string;
  risk?: string;
  scope?: string;
  request_digest?: string;
  /** AgentCreate 行安全投影（子 Agent 卡片渲染用）。 */
  subagent?: unknown;
};

/** 工具终态闭集：真实结果证据；其余状态在轮终态后一律「结果未确认」。 */
export const SETTLED_STEP_STATES: ReadonlySet<string> = new Set([
  "success", "error", "denied", "interrupted",
]);

type StepLike = { kind: RoundStepKind; block: RowBlock };

const stateOf = (step: StepLike): string =>
  (typeof step.block.state === "string" ? step.block.state : "");

/** 行是否已有真实终态证据（思考流结束、工具结果、已决权限、已答问答）。 */
export function stepSettled(step: StepLike): boolean {
  if (step.kind === "thinking") return step.block.stream_state !== "streaming";
  const state = stateOf(step);
  if (step.kind === "ask") return state === "answered" || SETTLED_STEP_STATES.has(state);
  if (step.kind === "permission") return state === "allowed" || state === "rejected";
  return SETTLED_STEP_STATES.has(state);
}

/** 行是否为真实失败证据（error/denied；权限 rejected 同口径）；interrupted 不计失败。 */
export function stepFailed(step: StepLike): boolean {
  const state = stateOf(step);
  if (step.kind === "permission") return state === "rejected";
  if (step.kind === "ask") return state === "error" || state === "denied" || state === "interrupted";
  return state === "error" || state === "denied";
}

const WAITING_TONE = { tone: "muted", icon: <ClockCircleOutlined /> };

/**
 * 行图标与色调。轮已终态（settled）而无终态证据的行给静态时钟——禁转圈、禁伪造
 * success/interrupted；轮在等待用户（waiting）时同样静态——等待不是运行；
 * 只有真正执行中（未 settled 且未 waiting）的行才允许执行圈。
 */
export function stateTone(state: string, settled: boolean, waiting = false): { tone: string; icon: ReactNode } {
  switch (state) {
    case "success": return { tone: "success", icon: <CheckCircleFilled /> };
    case "error":
    case "denied": return { tone: "error", icon: <CloseCircleFilled /> };
    case "interrupted": return { tone: "muted", icon: <MinusCircleOutlined /> };
    default: return settled || waiting
      ? WAITING_TONE
      : { tone: "running", icon: <LoadingOutlined spin /> };
  }
}

export interface ProcessRow {
  label: string;
  summary: string;
  tone: string;
  icon: ReactNode;
  detail: string[];
  /** 问答行结构化回执（与行模型共用同一次题干-答案匹配，卡片直接消费）。 */
  receipt?: AskReceiptItem[];
}

export interface AskReceiptItem {
  question: string;
  /** 答案行：多选一行以「、」分隔、自填另起一行；真实空答为一行「未作选择」，缺答案记录为空数组。 */
  answers: string[];
}

/** 按问题题干精确匹配官方 answers（不按序号兜底）；未命中即缺答案，不冒充空答。 */
export function askReceiptOf(block: RowBlock): AskReceiptItem[] {
  const questions = Array.isArray(block.questions) ? block.questions : [];
  const answers = Array.isArray(block.answers) ? block.answers : [];
  return questions.map((item, index) => {
    const stem = typeof item.question === "string" ? item.question : "";
    const header = typeof item.header === "string" ? item.header : "";
    const question = stem !== "" ? stem : header !== "" ? header : `问题 ${index + 1}`;
    const answer = stem !== "" ? answers.find((entry) => entry.question === stem) : undefined;
    if (answer === undefined) return { question, answers: [] };
    const selected = Array.isArray(answer.selected)
      ? answer.selected.filter((label): label is string => typeof label === "string") : [];
    const other = typeof answer.other === "string" && answer.other !== "" ? answer.other : "";
    const lines = [
      ...(selected.length > 0 ? [selected.join("、")] : []),
      ...(other !== "" ? [`其他：${other}`] : []),
    ];
    return { question, answers: lines.length > 0 ? lines : ["未作选择"] };
  });
}

const SYSTEM_REMINDER_TAG_RE = /<\/?system-reminder>/g;

/** denied 行内原因：取 result_text 首个非空行并剥离系统提醒标签（行内摘要透传拒绝原因）。 */
function deniedReasonOf(block: Record<string, unknown>): string {
  const raw = typeof block.result_text === "string" ? block.result_text : "";
  const line = raw.replace(SYSTEM_REMINDER_TAG_RE, "").split(/\r?\n/)
    .map((item) => item.trim()).find((item) => item !== "") ?? "";
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}

export function rowOf(step: StepLike, settled: boolean, waiting = false): ProcessRow {
  const block = step.block as unknown as Record<string, unknown>;
  if (step.kind === "thinking") {
    // 思考行摘要＝思考正文首行非空文案（行内单行溢出省略），正文走同一代码块
    const text = typeof block.text === "string" ? block.text : "";
    const streamState = typeof block.stream_state === "string" ? block.stream_state : "";
    const firstLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "") ?? "";
    return {
      label: "深度思考",
      summary: firstLine,
      ...(streamState === "streaming" && !settled && !waiting
        ? { tone: "running", icon: <LoadingOutlined spin /> }
        : { tone: "muted", icon: <BulbOutlined /> }),
      detail: text !== "" ? [text] : [],
    };
  }
  if (step.kind === "ask") {
    // 问答行（五轮反馈）：「问答 · 首问 header · 等待回答/已回答」，已答凭 tool_result 证据收口
    const state = stateOf(step);
    const questions = Array.isArray(block.questions)
      ? block.questions as Array<{ header?: unknown; question?: unknown }> : [];
    const firstHeader = questions.length > 0 && typeof questions[0]?.header === "string"
      ? questions[0].header as string : "";
    const outcome = state === "answered" ? "已回答"
      : state === "error" ? "已失败"
        : state === "denied" ? "已拒绝"
          : state === "interrupted" ? "已中断"
            : settled ? "结果未确认" : "等待回答";
    const terminal = ["answered", "error", "denied", "interrupted"].includes(state);
    return {
      label: "问答",
      summary: `${firstHeader !== "" ? firstHeader : "提问"} · ${outcome}`,
      ...(terminal
        ? stateTone(state === "answered" ? "success" : state === "interrupted" ? "muted" : "error", settled, waiting)
        : WAITING_TONE),
      detail: [],
      receipt: askReceiptOf(step.block),
    };
  }
  if (step.kind === "permission") {
    // 权限确认行（四轮反馈）：决定凭工具结果证据收口（allowed/rejected）
    const state = stateOf(step);
    const title = typeof block.title === "string" && block.title !== "" ? block.title : "工具请求";
    const outcome = state === "allowed" ? "已允许"
      : state === "rejected" ? "已拒绝"
        : settled ? "结果未确认" : "等待确认";
    const summary = typeof block.summary === "string" ? block.summary : "";
    return {
      label: "权限确认",
      summary: `${title} · ${outcome}`,
      ...(state === "allowed" || state === "rejected"
        ? stateTone(state === "allowed" ? "success" : "error", settled, waiting)
        : WAITING_TONE),
      detail: summary !== "" ? [summary] : [],
    };
  }
  const state = stateOf(step);
  const label = typeof block.title === "string" && block.title !== "" ? block.title : "工具";
  const rawSummary = typeof block.summary === "string" && block.summary !== ""
    ? block.summary
    : typeof block.result_summary === "string" ? block.result_summary : "";
  // 摘要自带工具名前缀（投影统一的「标题 · 目标值」形）：行内已由标签呈现，去重
  const stripped = rawSummary.startsWith(`${label} · `) ? rawSummary.slice(label.length + 3) : rawSummary;
  // 摘要与标签同名（如 TeamCreate 缺团队名时摘要即标题本身）时不重复展示
  const deniedReason = state === "denied" ? deniedReasonOf(block) : "";
  const summary = deniedReason !== ""
    ? deniedReason
    : stripped === label ? "" : stripped;
  const resultText = typeof block.result_text === "string" ? block.result_text : "";
  const detail: string[] = [];
  if (typeof block.summary === "string" && block.summary !== "") detail.push(block.summary);
  if (resultText !== "") detail.push(resultText);
  else if (typeof block.result_summary === "string" && block.result_summary !== "") detail.push(block.result_summary);
  return {
    label,
    summary: settled && !SETTLED_STEP_STATES.has(state) ? "结果未确认" : summary,
    ...stateTone(state, settled, waiting),
    detail,
  };
}
