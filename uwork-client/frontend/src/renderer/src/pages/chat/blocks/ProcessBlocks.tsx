/** 过程区分段组件（2026-12-02 六轮反馈：参考 WorkDeck 分段折叠；设计 §5.3）。

- 回合头＝头像＋名称＋状态行（进行中/已完成 · 耗时），共享细箭头控制过程区显隐；
- 思考游程＝「深度思考」独立折叠行（流式自动展开、收口折叠）；
- 工具游程＝「已处理 · 已执行 N」折叠组（运行中末组自动展开看实时行）；
- 叙事正文夹在组间常显（deriveRounds 分段）；行点击二级展开全文（灰底代码块）；
- 不使用 Think/ThoughtChain；颜色/动效全部走 token（chat.css）。
*/

import { useEffect, useState, type ReactNode } from "react";
import {
  BulbOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  LoadingOutlined,
  MinusCircleOutlined,
} from "@ant-design/icons";
import type { ChatRound, RoundStepKind, ThinkingBlock } from "../UWorkChatProvider";
import { IconChevronDown, IconChevronRight } from "../../../components/ui/ChevronIcon";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownConfig, markdownStreaming } from "../markdownConfig";

/** 组内行块的最小形状（deriveRounds 保证行块仅 tool/permission/ask）。 */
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

function rowOf(step: { kind: RoundStepKind; block: RowBlock }): {
  label: string; summary: string; tone: string; icon: ReactNode; detail: string[];
} {
  const block = step.block as unknown as Record<string, unknown>;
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

/** 净执行时长文案（§5.3 显示规则）：<60s＝不足 1 分钟；≥60s 向下取整分钟。 */
export function workedTextOf(totalMs: number): string {
  if (totalMs < 60_000) return "已工作不足 1 分钟";
  return `已工作 ${Math.floor(totalMs / 60_000)} 分钟`;
}

/** 终态耗时文案（六轮反馈：秒级「N秒」/「M分S秒」；净执行口径不变）。 */
export function durationTextOf(totalMs: number): string {
  if (totalMs < 60_000) return `${Math.round(totalMs / 1000)}秒`;
  const minutes = Math.floor(totalMs / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  return seconds === 0 ? `${minutes}分钟` : `${minutes}分${seconds}秒`;
}

export function useWorkedMs(workedMs: number, segmentStartedAt: string | null, running: boolean): number {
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

/** 回合头状态行口径：运行中＝进行中＋已工作；终态按 lifecycle 取词＋耗时。 */
function statusOf(lifecycle: string, running: boolean): { tone: string; label: string } {
  if (running) return { tone: "running", label: "进行中" };
  switch (lifecycle) {
    case "completed": return { tone: "success", label: "已完成" };
    case "interrupted": return { tone: "muted", label: "已打断" };
    case "stopped": return { tone: "muted", label: "已停止" };
    case "expired": return { tone: "muted", label: "已过期" };
    case "error": return { tone: "error", label: "失败" };
    case "admission_rejected": return { tone: "error", label: "未准入" };
    default: return { tone: "muted", label: "已结束" };
  }
}

export interface TurnHeaderProps {
  lifecycle: string;
  running: boolean;
  /** 过程区是否存在（无过程段时状态行不可折叠）。 */
  hasProcess: boolean;
  open: boolean;
  onToggle: () => void;
  workedMs?: number;
  segmentStartedAt?: string | null;
}

/** 回合头：头像＋名称一行，状态行（ dot＋状态·时长＋共享细箭头）一行。 */
export function TurnHeader({
  lifecycle, running, hasProcess, open, onToggle, workedMs = 0, segmentStartedAt = null,
}: TurnHeaderProps) {
  const totalWorkedMs = useWorkedMs(workedMs, segmentStartedAt, running);
  const status = statusOf(lifecycle, running);
  const duration = running ? workedTextOf(totalWorkedMs) : `耗时 ${durationTextOf(totalWorkedMs)}`;
  const body = (
    <>
      <span className={`uw-chat-turn-dot is-${status.tone}`} aria-hidden="true" />
      <span className="uw-chat-turn-status-text">{status.label} · {duration}</span>
      {hasProcess && (open
        ? <IconChevronDown className="uw-step-chevron" />
        : <IconChevronRight className="uw-step-chevron" />)}
    </>
  );
  return (
    <div className="uw-chat-turn-head">
      <span className="uw-chat-turn-id">
        <span className="uw-chat-turn-avatar" aria-hidden="true">U</span>
        <span className="uw-chat-turn-name">UWork</span>
      </span>
      {hasProcess ? (
        <button type="button" className="uw-chat-turn-status" aria-expanded={open} onClick={onToggle}>
          {body}
        </button>
      ) : (
        <span className="uw-chat-turn-status is-static">{body}</span>
      )}
    </div>
  );
}

/** 思考游程折叠行：流式自动展开、收口折叠；展开＝弱色 prose（非代码块）。 */
export function ThinkingRow({ blocks }: { blocks: ThinkingBlock[] }) {
  const streaming = blocks.some((block) => block.stream_state === "streaming");
  const [open, setOpen] = useState(streaming);
  useEffect(() => {
    setOpen(streaming);
  }, [streaming]);
  return (
    <section className="uw-thinking-row">
      <button type="button" className="uw-step-group-head" aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}>
        {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        <span className={`uw-step-icon is-${streaming ? "running" : "muted"}`}>
          {streaming ? <LoadingOutlined spin /> : <BulbOutlined />}
        </span>
        <span className="uw-step-group-title">深度思考</span>
      </button>
      {open && (
        <div className="uw-thinking-body">
          {blocks.map((block) => (
            <XMarkdown key={block.id} {...markdownConfig} content={block.text}
              streaming={markdownStreaming(block.stream_state === "streaming")} />
          ))}
        </div>
      )}
    </section>
  );
}

export interface ToolGroupProps {
  round: ChatRound<RowBlock>;
  /** 运行中末组默认展开看实时行；收口/终态折叠（用户可手动切换）。 */
  defaultOpen?: boolean;
}

/** 工具游程折叠组：组头「已处理 · 已执行 N」；行＝状态 icon＋标签＋摘要，点击二级展开全文。 */
export function ToolGroup({ round, defaultOpen = false }: ToolGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);

  const title = round.toolCount > 0
    ? `已处理 · 已执行 ${round.toolCount}`
    : round.steps.some((step) => step.kind === "permission") ? "权限确认"
    : round.steps.some((step) => step.kind === "ask") ? "问答"
    : "已处理";

  const toggleRow = (key: string): void => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <section className="uw-step-group">
      <button type="button" className="uw-step-group-head" aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}>
        {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        <span className="uw-step-group-title">{title}</span>
      </button>
      {open && (
        <div className="uw-step-rows">
          {round.steps.map((step, index) => {
            const key = `${step.kind}_${String(step.block.id ?? index)}`;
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