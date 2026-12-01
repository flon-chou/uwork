/** 执行链折叠块（2026-12-01 整改轮；四轮反馈改统一折叠；设计 §5.3）。

- 整个回复除尾部最终回复外统一折进一个块（WorkDeck 式）：思考/中间回复/工具/权限确认
  按时序排布，展开可见、收口只留组头（组头「执行工具 N 次，其中 M 次失败」/「权限确认」/「已思考」）；
- 中间回复＝链内正文（展开可见），工具/思考/权限为摘要行；行点击二级展开全文（灰底代码块）；
- 折叠态：运行中展开、收口折叠、终态全折叠（用户可手动切换）；
- 不使用 Think/ThoughtChain；颜色/动效全部走 token（chat.css）。
*/

import { useEffect, useState, type ReactNode } from "react";
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  LoadingOutlined,
  MinusCircleOutlined,
} from "@ant-design/icons";
import type { ChatRound, RoundStepKind } from "../UWorkChatProvider";
import { IconChevronDown, IconChevronRight } from "../../../components/ui/ChevronIcon";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownConfig, markdownStreaming } from "../markdownConfig";

/** 组内行块的最小形状（deriveRounds 保证行块仅 thinking/tool/permission）。 */
type RowBlock = { id?: string; type: string };

function stateTone(state: string): { tone: string; icon: ReactNode } {
  switch (state) {
    case "success": return { tone: "success", icon: <CheckCircleFilled /> };
    case "error":
    case "denied": return { tone: "error", icon: <CloseCircleFilled /> };
    case "interrupted": return { tone: "muted", icon: <MinusCircleOutlined /> };
    default: return { tone: "running", icon: <LoadingOutlined spin /> };
  }
}

function firstLine(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = value.split("\n").find((item) => item.trim() !== "") ?? "";
  return line.trim();
}

function rowOf(step: { kind: RoundStepKind; block: RowBlock }): {
  label: string; summary: string; tone: string; icon: ReactNode; detail: string[];
} {
  const block = step.block as unknown as Record<string, unknown>;
  if (step.kind === "thinking") {
    const text = typeof block.text === "string" ? block.text : "";
    const streaming = block.stream_state === "streaming";
    return {
      label: "思考",
      summary: firstLine(text) || (streaming ? "思考中…" : ""),
      tone: streaming ? "running" : "muted",
      icon: streaming ? <LoadingOutlined spin /> : <ClockCircleOutlined />,
      detail: text !== "" ? [text] : [],
    };
  }
  if (step.kind === "ask") {
    // 问答行（五轮反馈）：「问答 · 首问 header · 等待回答/已回答」，已答凭 tool_result 证据收口
    const state = typeof block.state === "string" ? block.state : "";
    const questions = Array.isArray(block.questions) ? block.questions as Array<{ header?: unknown }> : [];
    const firstHeader = questions.length > 0 && typeof questions[0]?.header === "string"
      ? questions[0].header as string : "";
    const outcome = state === "answered" ? "已回答" : "等待回答";
    return {
      label: "问答",
      summary: `${firstHeader !== "" ? firstHeader : "提问"} · ${outcome}`,
      ...(state === "answered"
        ? stateTone("success")
        : { tone: "running", icon: <ClockCircleOutlined /> }),
      detail: questions.map((item) => String(item.header ?? "")),
    };
  }
  if (step.kind === "permission") {
    // 权限确认行（四轮反馈）：随执行链聚合展示；决定凭工具结果证据收口（allowed/rejected）
    const state = typeof block.state === "string" ? block.state : "";
    const title = typeof block.title === "string" && block.title !== "" ? block.title : "工具请求";
    const outcome = state === "allowed" ? "已允许" : state === "rejected" ? "已拒绝" : "等待确认";
    const summary = typeof block.summary === "string" ? block.summary : "";
    return {
      label: "权限确认",
      summary: `${title} · ${outcome}`,
      ...stateTone(state === "allowed" ? "success" : state === "rejected" ? "error" : state),
      detail: summary !== "" ? [summary] : [],
    };
  }
  const state = typeof block.state === "string" ? block.state : "";
  const label = typeof block.title === "string" && block.title !== "" ? block.title : "工具";
  const rawSummary = typeof block.summary === "string" && block.summary !== ""
    ? block.summary
    : typeof block.result_summary === "string" ? block.result_summary : "";
  // 摘要自带工具名前缀（投影统一的「标题 · 目标值」形）：行内已由标签呈现，去重
  const summary = rawSummary.startsWith(`${label} · `) ? rawSummary.slice(label.length + 3) : rawSummary;
  const resultText = typeof block.result_text === "string" ? block.result_text : "";
  const detail: string[] = [];
  if (typeof block.summary === "string" && block.summary !== "") detail.push(block.summary);
  if (resultText !== "") detail.push(resultText);
  else if (typeof block.result_summary === "string" && block.result_summary !== "") detail.push(block.result_summary);
  return {
    label,
    summary,
    ...stateTone(state),
    detail,
  };
}

export interface StepGroupProps {
  round: ChatRound<RowBlock>;
  /** 本轮消息运行中（当前组默认展开；收口/终态折叠）。 */
  running: boolean;
  /** 净执行时长基线（五轮反馈，毫秒；内核 worked_ms 权威值）。 */
  workedMs?: number;
  /** 当前段起点墙钟（running 段内非空；本地 1s tick 合成 live 值）。 */
  segmentStartedAt?: string | null;
}

/** 净执行时长文案（§5.3 显示规则）：<60s＝不足 1 分钟；≥60s 向下取整分钟。 */
export function workedTextOf(totalMs: number): string {
  if (totalMs < 60_000) return "已工作不足 1 分钟";
  return `已工作 ${Math.floor(totalMs / 60_000)} 分钟`;
}

function useWorkedMs(workedMs: number, segmentStartedAt: string | null, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || segmentStartedAt === null || segmentStartedAt === "") return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000); // 运行中本地 1s tick（§5.3）
    return () => window.clearInterval(timer);
  }, [running, segmentStartedAt]);
  const segmentMs = running && segmentStartedAt !== null && segmentStartedAt !== ""
    ? Math.max(0, now - Date.parse(segmentStartedAt)) : 0;
  return workedMs + (Number.isNaN(segmentMs) ? 0 : segmentMs);
}

export function StepGroup({ round, running, workedMs = 0, segmentStartedAt = null }: StepGroupProps) {
  const [open, setOpen] = useState(running);
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setOpen(running); // 运行中展开、收口与终态折叠（§5.3）
  }, [running]);
  const totalWorkedMs = useWorkedMs(workedMs, segmentStartedAt, running);

  const title = round.toolCount > 0
    ? `执行工具 ${round.toolCount} 次，其中 ${round.failedToolCount} 次失败`
    : round.steps.some((step) => step.kind === "permission") ? "权限确认"
    : round.steps.some((step) => step.kind === "ask") ? "问答"
    : "已思考";

  const toggleRow = (key: string): void => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <section className="uw-step-group" data-running={running ? "true" : "false"}>
      <button type="button" className="uw-step-group-head" aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}>
        {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        <span className="uw-step-group-title">
          {title}
          <span className="uw-step-group-worked"> · {workedTextOf(totalWorkedMs)}</span>
        </span>
      </button>
      {open && (
        <div className="uw-step-rows">
          {round.steps.map((step, index) => {
            const key = `${step.kind}_${String(step.block.id ?? index)}`;
            // 中间回复＝链内正文（四轮反馈：折叠在链内、展开可见），不走摘要行
            if (step.kind === "text") {
              const block = step.block as unknown as { markdown?: unknown; stream_state?: unknown };
              const markdown = typeof block.markdown === "string" ? block.markdown : "";
              const streaming = block.stream_state === "streaming";
              return (
                <div key={key} className="uw-chat-block" data-block-type="text">
                  <XMarkdown {...markdownConfig} content={markdown} streaming={markdownStreaming(streaming)} />
                </div>
              );
            }
            const row = rowOf(step);
            const expanded = expandedRows.has(key);
            return (
              <div key={key} className="uw-step-item" data-kind={step.kind}>
                <button type="button" className="uw-step-row" aria-expanded={expanded}
                  onClick={() => toggleRow(key)}>
                  <span className={`uw-step-icon is-${row.tone}`}>{row.icon}</span>
                  <span className="uw-step-label">{row.label}</span>
                  {row.summary !== "" && (
                    <>
                      <span className="uw-step-sep" aria-hidden="true">·</span>
                      <span className="uw-step-summary">{row.summary}</span>
                    </>
                  )}
                </button>
                {expanded && row.detail.length > 0 && (
                  <div className="uw-step-detail">
                    {row.detail.map((text, detailIndex) => (
                      <pre key={`${key}_${detailIndex}`} className="uw-step-code">{text}</pre>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
