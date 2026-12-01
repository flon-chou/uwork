/** 执行链折叠组（2026-12-01 整改轮；设计 §5.3）。

- 一轮聚合为一个组：组头按组内行统计（「执行工具 N 次，其中 M 次失败」；纯思考组「已思考」）；
- 组内行＝状态图标＋标签＋` · `＋单行截断摘要；思考行与工具行同一视觉规格；
- 折叠态：运行中展开、收口折叠、终态全折叠（用户可手动切换）；行点击二级展开全文（灰底代码块）；
- 不使用 Think/ThoughtChain；颜色/动效全部走 token（chat.css）。
*/

import { useEffect, useState, type ReactNode } from "react";
import {
  CheckCircleFilled,
  ClockCircleOutlined,
  CloseCircleFilled,
  LoadingOutlined,
  MessageOutlined,
  MinusCircleOutlined,
} from "@ant-design/icons";
import type { ChatRound, RoundStepKind } from "../UWorkChatProvider";
import { IconChevronDown, IconChevronRight } from "../../../components/ui/ChevronIcon";

/** 组内行块的最小形状（deriveRounds 保证行块仅 thinking/text/tool）。 */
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
  if (step.kind === "text") {
    const text = typeof block.markdown === "string" ? block.markdown : "";
    return {
      label: "已回复",
      summary: firstLine(text),
      tone: "muted",
      icon: <MessageOutlined />,
      detail: text !== "" ? [text] : [],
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
}

export function StepGroup({ round, running }: StepGroupProps) {
  const [open, setOpen] = useState(running);
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setOpen(running); // 运行中展开、收口与终态折叠（§5.3）
  }, [running]);

  const title = round.toolCount > 0
    ? `执行工具 ${round.toolCount} 次，其中 ${round.failedToolCount} 次失败`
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
        <span className="uw-step-group-title">{title}</span>
      </button>
      {open && (
        <div className="uw-step-rows">
          {round.steps.map((step, index) => {
            const row = rowOf(step);
            const key = `${step.kind}_${String(step.block.id ?? index)}`;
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
