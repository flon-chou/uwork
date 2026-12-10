/** 过程区分段组件（2026-12-02 七轮反馈：参考 WorkDeck 分段折叠；设计 §5.3）。

- 回合头＝头像＋名称行（常显）＋链级头（仅终态在位：dot＋状态词·耗时＋共享细箭头，
  收起态箭头隐藏）；忙态不出链级头，链体恒展开；
- 过程组＝连续 thinking/tool 游程（组头＝状态词＋计数副串「已执行 N · 失败 M」；
  单行组无组头平铺）；组内「深度思考」行（行尾共享细箭头二级展开全文）；
- 已决 HITL 回执＝链内原位一等行（不归组不折叠）；挂起卡在发送框槽（Chat.tsx 承载）；
- 叙事正文夹在组间常显（deriveRounds 分段）；工具行点击二级展开全文（灰底代码块）；
- 当前工具步骤开始即自动展开当前组与当前行；用户显式收起优先，后续结果帧不抢；
- 轮终态后无结果证据的行＝静态「结果未确认」（行模型见 stepRows）；
- 不使用 Think/ThoughtChain；颜色/动效全部走 token（chat.css）。
*/

import { useEffect, useState, type ReactNode } from "react";
import { BulbOutlined, LoadingOutlined } from "@ant-design/icons";
import type { ChatRound, RoundStep, RoundStepKind, ThinkingBlock } from "../UWorkChatProvider";
import { rowOf, stepFailed, stepSettled } from "./stepRows";
import type { RowBlock } from "./stepRows";
import { IconChevronDown, IconChevronRight } from "../../../components/ui/ChevronIcon";
import { parseTimestamp } from "../../../format/datetime";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownConfig, markdownStreaming } from "../markdownConfig";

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
    ? Math.max(0, now - (parseTimestamp(segmentStartedAt)?.getTime() ?? now)) : 0;
  return workedMs + (Number.isNaN(segmentMs) ? 0 : segmentMs);
}

/** 链级头状态词（终态闭集：已完成/已失败/已中断/已停止；其余终态中性收尾）。 */
function chainStatusOf(lifecycle: string): { tone: string; label: string } {
  switch (lifecycle) {
    case "completed": return { tone: "success", label: "已完成" };
    case "error": return { tone: "error", label: "已失败" };
    case "interrupted": return { tone: "muted", label: "已中断" };
    case "stopped": return { tone: "muted", label: "已停止" };
    default: return { tone: "muted", label: "已结束" };
  }
}

/**
 * 组头状态词：等待用户时＝等待中；忙态末组按组内末帧分档（思考＝正在思考，其余＝处理中）；
 * 「已失败」只给含真实失败步骤的组（不把轮末失败摊派给已恢复的早期工具）；
 * 终态末组按 lifecycle（interrupted＝已中断）；其余（历史组）＝已处理。
 */
export function groupStatusOf(opts: {
  busy: boolean;
  isTail: boolean;
  lifecycle: string;
  lastKind: RoundStepKind;
  failedStep?: boolean;
  waiting?: boolean;
}): string {
  if (opts.busy && opts.isTail) {
    if (opts.waiting === true) return "等待中";
    return opts.lastKind === "thinking" ? "正在思考" : "处理中";
  }
  if (opts.failedStep === true) return "已失败";
  if (opts.isTail && opts.lifecycle === "interrupted") return "已中断";
  return "已处理";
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

/** 回合头：头像＋名称行常显；链级头仅终态在位（dot＋状态·耗时＋共享细箭头）。 */
export function TurnHeader({
  lifecycle, running, hasProcess, open, onToggle, workedMs = 0, segmentStartedAt = null,
}: TurnHeaderProps) {
  const totalWorkedMs = useWorkedMs(workedMs, segmentStartedAt, running);
  const status = chainStatusOf(lifecycle);
  const body = (
    <>
      <span className={`uw-chat-turn-dot is-${status.tone}`} aria-hidden="true" />
      <span className="uw-chat-turn-status-text">{status.label} · 耗时 {durationTextOf(totalWorkedMs)}</span>
      {hasProcess && (
        <span className={`uw-chat-turn-toggle${open ? "" : " is-hidden"}`}>
          {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        </span>
      )}
    </>
  );
  return (
    <div className="uw-chat-turn-head">
      <span className="uw-chat-turn-id">
        <span className="uw-chat-turn-avatar" aria-hidden="true">U</span>
        <span className="uw-chat-turn-name">UWork</span>
      </span>
      {!running && (hasProcess ? (
        <button type="button" className="uw-chat-turn-status" aria-expanded={open} onClick={onToggle}>
          {body}
        </button>
      ) : (
        <span className="uw-chat-turn-status is-static">{body}</span>
      ))}
    </div>
  );
}

/** 组内「深度思考」行：行尾共享细箭头二级展开全文（弱色 prose，非代码块）。 */
export function ThinkingRow({ blocks, settled = false, waiting = false }: {
  blocks: ThinkingBlock[];
  settled?: boolean;
  waiting?: boolean;
}) {
  const streaming = blocks.some((block) => block.stream_state === "streaming");
  // 转圈口径同 stepRows.stateTone：轮已终态或本轮在等用户时静态呈现，
  // 不因块仍带 streaming 标记而永久转圈
  const active = streaming && !settled && !waiting;
  const [touched, setTouched] = useState(false);
  const [open, setOpen] = useState(streaming);
  useEffect(() => {
    if (!touched) setOpen(streaming);
  }, [streaming, touched]);
  return (
    <div className="uw-thinking-row">
      <button type="button" className="uw-step-think-head" aria-expanded={open}
        onClick={() => {
          setTouched(true);
          setOpen((prev) => !prev);
        }}>
        <span className={`uw-step-icon is-${active ? "running" : "muted"}`}>
          {active ? <LoadingOutlined spin /> : <BulbOutlined />}
        </span>
        <span className="uw-step-think-title">深度思考</span>
        {open
          ? <IconChevronDown className="uw-step-chevron is-row-end" />
          : <IconChevronRight className="uw-step-chevron is-row-end" />}
      </button>
      {open && (
        <div className="uw-thinking-body">
          {blocks.map((block) => (
            <XMarkdown key={block.id} {...markdownConfig} content={block.text}
              streaming={markdownStreaming(block.stream_state === "streaming")} />
          ))}
        </div>
      )}
    </div>
  );
}

/** 已决 HITL 回执（一等行）：链内原位只读留痕，不归组不折叠。 */
export function HitlReceipt({ kind, block }: { kind: "ask" | "permission"; block: RowBlock }) {
  const row = rowOf({ kind, block }, true);
  return (
    <div className="uw-step-item uw-step-hitl" data-kind={kind}>
      <span className={`uw-step-icon is-${row.tone}`}>{row.icon}</span>
      <span className="uw-step-label">{row.label}</span>
      {row.summary !== "" && (
        <>
          <span className="uw-step-sep" aria-hidden="true">·</span>
          <span className="uw-step-summary">{row.summary}</span>
        </>
      )}
    </div>
  );
}

/** 组内渲染行：连续 thinking 合并为一条「深度思考」行，其余为往返行。 */
type GroupRow =
  | { kind: "think"; key: string; blocks: ThinkingBlock[] }
  | { kind: "row"; key: string; step: RoundStep<RowBlock> };

function groupRowsOf(steps: RoundStep<RowBlock>[]): GroupRow[] {
  const rows: GroupRow[] = [];
  for (const step of steps) {
    const previous = rows[rows.length - 1];
    if (step.kind === "thinking") {
      const blocks = (step.block as unknown as ThinkingBlock);
      if (previous !== undefined && previous.kind === "think") {
        previous.blocks = [...previous.blocks, blocks];
        continue;
      }
      rows.push({ kind: "think", key: `think_${String(step.block.id ?? rows.length)}`, blocks: [blocks] });
      continue;
    }
    rows.push({ kind: "row", key: `${step.kind}_${String(step.block.id ?? rows.length)}`, step });
  }
  return rows;
}

export interface ProcessGroupProps {
  round: ChatRound<RowBlock>;
  /** 组头状态词（六档闭集）。 */
  status: string;
  /** 受控开合（用户显式优先，不被后续帧覆盖）。 */
  open: boolean;
  onToggle: () => void;
  /** 轮次进行中（当前工具步骤自动展开）。 */
  active?: boolean;
  /** 轮次已终态（无结果证据的行显示静态「结果未确认」，禁转圈）。 */
  settled?: boolean;
  /** 轮次失败（自动展开真实失败步骤：最后错误或未收尾步骤）。 */
  failed?: boolean;
  /** 轮次在等待用户（回答/确认/名额）：行静态呈现，不转执行圈。 */
  waiting?: boolean;
}

/** 过程组：组头＝状态词＋计数副串；单行组无组头平铺；行点击二级展开全文。 */
export function ProcessGroup({
  round, status, open, onToggle, active = false, settled = false, failed = false, waiting = false,
}: ProcessGroupProps) {
  // 行级开合两轴：显式展开/显式收起都记用户意图，自动展开只在无显式记录时生效
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(new Set());
  const [closedRows, setClosedRows] = useState<ReadonlySet<string>>(new Set());
  const rows = groupRowsOf(round.steps);
  const countText = [
    round.executed > 0 ? `已执行 ${round.executed}` : "",
    round.failed > 0 ? `失败 ${round.failed}` : "",
  ].filter(Boolean).join(" · ");

  // 当前步骤＝组内最后一个尚无终态证据的往返行（工具开始时自动展开）
  const currentKey = (() => {
    if (!active) return null;
    const last = rows[rows.length - 1];
    return last !== undefined && last.kind === "row" && !stepSettled(last.step) ? last.key : null;
  })();
  // 失败指向＝最后一条真实失败行；没有失败行时指向最后一条未收尾行
  const focusKey = (() => {
    if (!failed) return null;
    const failedRow = [...rows].reverse().find((row) => row.kind === "row" && stepFailed(row.step));
    if (failedRow !== undefined) return failedRow.key;
    const unclosed = [...rows].reverse().find((row) => row.kind === "row" && !stepSettled(row.step));
    return unclosed?.key ?? null;
  })();

  const isExpanded = (key: string): boolean => {
    if (closedRows.has(key)) return false; // 用户显式收起优先，后续帧不抢
    return openRows.has(key) || key === currentKey || key === focusKey;
  };

  const toggleRow = (key: string): void => {
    const expanded = isExpanded(key);
    setOpenRows((prev) => {
      const next = new Set(prev);
      if (expanded) next.delete(key); else next.add(key);
      return next;
    });
    setClosedRows((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(key); else next.delete(key);
      return next;
    });
  };

  const renderRows = (): ReactNode[] => rows.map((row) => {
    if (row.kind === "think") {
      return <ThinkingRow key={row.key} blocks={row.blocks} settled={settled} waiting={waiting} />;
    }
    const expanded = isExpanded(row.key);
    const detail = rowOf(row.step, settled, waiting);
    return (
      <div key={row.key} className="uw-step-item" data-kind={row.step.kind}>
        <button type="button" className="uw-step-row" aria-expanded={expanded}
          onClick={() => toggleRow(row.key)}>
          <span className={`uw-step-icon is-${detail.tone}`}>{detail.icon}</span>
          <span className="uw-step-label">{detail.label}</span>
          {detail.summary !== "" && (
            <>
              <span className="uw-step-sep" aria-hidden="true">·</span>
              <span className="uw-step-summary">{detail.summary}</span>
            </>
          )}
        </button>
        {expanded && detail.detail.length > 0 && (
          <div className="uw-step-detail">
            {detail.detail.map((text, detailIndex) => (
              <pre key={`${row.key}_${detailIndex}`} className="uw-step-code uw-tool-result-scroll">{text}</pre>
            ))}
          </div>
        )}
      </div>
    );
  });

  // 单行组无组头平铺（段头是组级语汇，单行无组可陈）
  if (rows.length <= 1) {
    return (
      <section className="uw-step-group is-single">
        <div className="uw-step-rows">{renderRows()}</div>
      </section>
    );
  }

  return (
    <section className="uw-step-group">
      <button type="button" className="uw-step-group-head" aria-expanded={open}
        onClick={onToggle}>
        {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        <span className="uw-step-group-title">
          {status}
          {countText !== "" && <span className="uw-step-group-counts"> · {countText}</span>}
        </span>
      </button>
      {open && <div className="uw-step-rows">{renderRows()}</div>}
    </section>
  );
}
