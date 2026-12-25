/** 过程区分段组件（2026-12-02 七轮反馈：参考 WorkDeck 分段折叠；设计 §5.3）。

- 回合头不设头像与名称，状态行常显：忙态＝dot＋「处理中」（等待用户＝「等待中」，无耗时）；
  终态＝dot＋状态词·耗时＋共享细箭头（收起态箭头隐藏）；忙态链体恒展开、不出折叠箭头；
- 过程组＝连续 thinking/tool 游程（组头＝状态词＋计数副串「已执行 N · 失败 M」；
  单行组无组头平铺）；组内「深度思考」行与工具行同款（无参数摘要，正文走同一代码块）；
- 已决 HITL 回执＝链内原位一等行（不归组，可点击展开详情）；挂起卡在发送框槽（Chat.tsx 承载）；
- 叙事正文夹在组间常显（deriveRounds 分段）；步骤行（工具与思考）点击二级展开全文（灰底代码块）；
- 组内行区是唯一滚动容器（限高内滚、展开行头贴顶、流式贴底跟随），代码块不自带滚动层；
- 当前步骤开始即自动展开当前组与当前行；用户显式收起优先，后续结果帧不抢；
- 轮终态后无结果证据的行＝静态「结果未确认」（行模型见 stepRows）；
- 不使用 Think/ThoughtChain；颜色/动效全部走 token（chat.css）。
*/

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ChatRound, RoundStep, RoundStepKind, ThinkingBlock } from "../UWorkChatProvider";
import { rowOf, stepFailed, stepSettled } from "./stepRows";
import type { AskReceiptItem, ProcessRow, RowBlock } from "./stepRows";
import { IconChevronDown, IconChevronRight } from "../../../components/ui/ChevronIcon";
import { useAttachmentPanel } from "../../../components/attachmentPanelStore";
import { useSubAgentState } from "../subAgentStore";
import {
  createdSubAgentMember, subAgentCardResolvable, subAgentInfoOfBlock,
  subAgentRoleLabel, subAgentStatusOf,
} from "../subAgentModel";

/** 终态耗时文案（六轮反馈：秒级「N秒」/「M分S秒」；净执行口径不变）。 */
export function durationTextOf(totalMs: number): string {
  if (totalMs < 60_000) return `${Math.round(totalMs / 1000)}秒`;
  const minutes = Math.floor(totalMs / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  return seconds === 0 ? `${minutes}分钟` : `${minutes}分${seconds}秒`;
}

/** 等待用户生命周期（回合头与过程组同词「等待中」，不转执行圈）。 */
const WAITING_LIFECYCLES: ReadonlySet<string> = new Set([
  "awaiting_permission", "awaiting_external_result", "waiting_admission",
]);

/** 链级头状态词：忙态＝处理中（等待用户＝等待中）；终态闭集：已完成/已失败/已中断/已停止/已结束。 */
function chainStatusOf(lifecycle: string, running: boolean): { tone: string; label: string } {
  if (running) {
    return WAITING_LIFECYCLES.has(lifecycle)
      ? { tone: "muted", label: "等待中" }
      : { tone: "running", label: "处理中" };
  }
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
 * 终态末组按 lifecycle（interrupted＝已中断）；其余（历史组与成功/失败轮的已收尾组）＝已处理。
 * 组级不设失败状态词：工具失败由计数「失败 M」与行内失败标记保真，轮级失败由回合头承担。
 */
export function groupStatusOf(opts: {
  busy: boolean;
  isTail: boolean;
  lifecycle: string;
  lastKind: RoundStepKind;
  waiting?: boolean;
}): string {
  if (opts.busy && opts.isTail) {
    if (opts.waiting === true) return "等待中";
    return opts.lastKind === "thinking" ? "正在思考" : "处理中";
  }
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
  /** 净执行时长（轮读权威值；仅终态展示；无数据不展示耗时）。 */
  workedMs?: number;
}

/** 回合头：不设头像与名称，状态行常显；忙态＝处理中/等待中（无耗时、链体恒展开不出折叠）；终态＝状态·耗时＋共享细箭头。 */
export function TurnHeader({
  lifecycle, running, hasProcess, open, onToggle, workedMs,
}: TurnHeaderProps) {
  const status = chainStatusOf(lifecycle, running);
  const foldable = !running && hasProcess;
  const body = (
    <>
      <span className={`uw-chat-turn-dot is-${status.tone}`} aria-hidden="true" />
      <span className="uw-chat-turn-status-text">
        {status.label}{!running && workedMs !== undefined ? ` · 耗时 ${durationTextOf(workedMs)}` : ""}
      </span>
      {foldable && (
        <span className={`uw-chat-turn-toggle${open ? "" : " is-hidden"}`}>
          {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
        </span>
      )}
    </>
  );
  return (
    <div className="uw-chat-turn-head">
      {foldable ? (
        <button type="button" className="uw-chat-turn-status" aria-expanded={open} onClick={onToggle}>
          {body}
        </button>
      ) : (
        <span className="uw-chat-turn-status is-static">{body}</span>
      )}
    </div>
  );
}

/** 流式详情贴底跟随：内容增长时，用户未上翻（距底不超过 24px）则滚到底。
 *
 * 返回回调 ref：行区会随组折叠卸载、再展开重挂，监听须跟着节点重挂；对象 ref 的身份
 * 不变，依赖它的 effect 不会重跑，监听会留在已卸载的旧节点上。
 */
export function useStreamFollow(active: boolean, growthKey: string): (node: HTMLElement | null) => void {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const pinnedRef = useRef(true);
  const nodeRef = useRef<HTMLElement | null>(null);
  const attach = useCallback((next: HTMLElement | null): void => {
    if (next === nodeRef.current) return;
    nodeRef.current = next;
    pinnedRef.current = true; // 换了滚动容器：用户还没对它表达过意图，重新贴底
    setNode(next);
  }, []);
  useEffect(() => {
    if (node === null) return undefined;
    const onScroll = (): void => {
      pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight <= 24;
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => node.removeEventListener("scroll", onScroll);
  }, [node]);
  useLayoutEffect(() => {
    if (!active || node === null || !pinnedRef.current) return;
    node.scrollTop = node.scrollHeight;
  }, [active, growthKey, node]);
  return attach;
}

/** 步骤详情：正文走灰底代码块（滚动由所在行区或回执详情区承担）。 */
function StepDetail({ texts }: { texts: string[] }) {
  return (
    <div className="uw-step-detail">
      {texts.map((text, index) => <pre key={index} className="uw-step-code">{text}</pre>)}
    </div>
  );
}

/** 问答回执卡片：所有问题一张细描边卡片（语义 dl/dt/dd：问题主色、答案行次要色）。 */
function AskReceiptCard({ items }: { items: AskReceiptItem[] }) {
  return (
    <dl className="uw-ask-receipt">
      {items.map((item, index) => (
        <div key={`${String(index)}:${item.question}`} className="uw-ask-receipt-item">
          <dt className="uw-ask-receipt-question">{item.question}</dt>
          {item.answers.length > 0 && (
            <dd className="uw-ask-receipt-answer">
              {item.answers.map((line, lineIndex) => (
                <span key={lineIndex} className="uw-ask-receipt-answer-line">{line}</span>
              ))}
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

/** 过程步骤行（工具/思考/已决回执共用）：有详情才渲染为可展开控件；结构化 details 复用同一头部与开合语义。 */
function StepRow({ kind, row, expanded, onToggle, details }: {
  kind: string; row: ProcessRow; expanded: boolean; onToggle: () => void; details?: ReactNode;
}) {
  const hasDetail = details !== undefined || row.detail.length > 0;
  const head = (
    <>
      <span className={`uw-step-icon is-${row.tone}`}>{row.icon}</span>
      <span className="uw-step-label">{row.label}</span>
      {row.summary !== "" && (
        <>
          <span className="uw-step-sep" aria-hidden="true">·</span>
          <span className="uw-step-summary">{row.summary}</span>
        </>
      )}
    </>
  );
  return (
    <div className="uw-step-item" data-kind={kind} data-expanded={hasDetail && expanded ? "" : undefined}>
      {hasDetail ? (
        <button type="button" className="uw-step-row" aria-expanded={expanded} onClick={onToggle}>
          {head}
        </button>
      ) : (
        <div className="uw-step-row is-static">{head}</div>
      )}
      {hasDetail && expanded && (details ?? <StepDetail texts={row.detail} />)}
    </div>
  );
}

/** 子 Agent 独立卡片段（AgentCreate）：名称＋角色＋真实状态＋共享细箭头。
 *  解析证据＝当前活跃团队代际（Leader 历史成功 TeamCreate/TeamDelete 边界）内成功创建的卡片，
 *  且只在当前团队详情中匹配同名 created 成员（官方 session_id 身份）；失败/旧代际/无边界证据
 *  的卡片保守开未找到标签，不按名称猜跨团队归属、不误选同名邀请成员。 */
export function SubAgentCard({ block, settled }: { block: RowBlock; settled: boolean }) {
  const info = subAgentInfoOfBlock(block);
  const { openSubAgentTab } = useAttachmentPanel();
  const subAgents = useSubAgentState();
  if (info === null) return null;
  const cardId = block.tool_call_id !== undefined && block.tool_call_id !== ""
    ? block.tool_call_id
    : (block.id ?? "");
  const card = subAgents.cards[cardId];
  const cardGeneration = card?.generation ?? null;
  const resolvable = subAgentCardResolvable(card);
  const member = resolvable && subAgents.team !== null
    ? createdSubAgentMember(subAgents.team, info.name)
    : null;
  const stream = member !== null ? subAgents.streams[member.session_id] : undefined;
  const status = subAgentStatusOf({
    toolState: typeof block.state === "string" ? block.state : "",
    ...(member !== null ? { memberStatus: member.status } : {}),
    ...(stream !== undefined ? {
      messages: stream.chat.messages,
      seeded: stream.seeded,
      liveLifecycle: stream.liveLifecycle,
      liveSeq: stream.liveSeq,
    } : {}),
    teamSeq: subAgents.teamObservedSeq,
    settled,
  });
  const roleLabel = subAgentRoleLabel(info.role);
  const displayName = info.name !== "" ? info.name : "子 Agent";
  const handleOpen = (): void => {
    if (!resolvable) {
      openSubAgentTab({
        name: info.name,
        evidence: {
          cardId,
          teamId: null,
          generation: cardGeneration,
          resolvable: false,
        },
      });
      return;
    }
    if (member !== null) {
      openSubAgentTab({ sessionId: member.session_id, name: member.name !== "" ? member.name : displayName });
      return;
    }
    openSubAgentTab({
      name: info.name,
      evidence: {
        cardId,
        teamId: subAgents.team !== null ? subAgents.team.id : null,
        generation: cardGeneration,
        resolvable: true,
      },
    });
  };
  return (
    <div className="uw-step-item" data-kind="subagent">
      <button
        type="button"
        className="uw-subagent-row"
        aria-label={`查看子 Agent ${displayName} 详情，${roleLabel}，${status.label}`}
        onClick={handleOpen}
      >
        <span className={`uw-subagent-status-dot is-${status.tone}`} aria-hidden="true" />
        <span className="uw-subagent-row-name">{displayName}</span>
        <span className="uw-subagent-row-role">{roleLabel}</span>
        <span className="uw-subagent-row-state">{status.label}</span>
        <IconChevronRight className="uw-subagent-row-chevron" />
      </button>
    </div>
  );
}

/** 已决 HITL 回执（一等行）：链内原位可展开详情，不归组；问答走结构化卡片，权限保持脱敏摘要。 */
export function HitlReceipt({ kind, block }: { kind: "ask" | "permission"; block: RowBlock }) {
  const [open, setOpen] = useState(false);
  const row = rowOf({ kind, block }, true);
  const receipt = row.receipt ?? [];
  const details = receipt.length > 0 ? <AskReceiptCard items={receipt} /> : undefined;
  return <StepRow kind={kind} row={row} expanded={open} onToggle={() => setOpen((prev) => !prev)} details={details} />;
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

/** 组内行统一取步骤：思考行把连续思考块合并为一条无参数步骤。 */
function stepOfRow(row: GroupRow): RoundStep<RowBlock> | null {
  if (row.kind === "row") return row.step;
  const first = row.blocks[0];
  if (first === undefined) return null;
  const last = row.blocks[row.blocks.length - 1];
  return {
    kind: "thinking",
    block: {
      id: first.id,
      type: "thinking",
      text: row.blocks.map((block) => block.text).join("\n\n"),
      stream_state: last?.stream_state ?? "done",
    },
  };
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

  // 当前步骤＝组内最后一个尚无终态证据的行（工具或流式思考开始时自动展开）
  const currentKey = (() => {
    if (!active) return null;
    const last = rows[rows.length - 1];
    if (last === undefined) return null;
    const step = stepOfRow(last);
    return step !== null && !stepSettled(step) ? last.key : null;
  })();
  // 失败指向＝最后一条真实失败行；没有失败行时指向最后一条未收尾行
  const focusKey = (() => {
    if (!failed) return null;
    const failedRow = [...rows].reverse().find((row) => {
      const step = stepOfRow(row);
      return step !== null && stepFailed(step);
    });
    if (failedRow !== undefined) return failedRow.key;
    const unclosed = [...rows].reverse().find((row) => {
      const step = stepOfRow(row);
      return step !== null && !stepSettled(step);
    });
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

  // 行区是组内唯一的滚动容器：末行流式增长时贴底跟随，用户上翻即停
  const lastStep = rows.length > 0 ? stepOfRow(rows[rows.length - 1]!) : null;
  const lastStreaming = lastStep !== null && active && !settled && !waiting
    && !stepSettled(lastStep);
  const followRef = useStreamFollow(
    lastStreaming,
    lastStreaming && lastStep !== null ? rowOf(lastStep, settled, waiting).detail.at(-1) ?? "" : "",
  );

  const renderRows = (): ReactNode[] => rows.map((row) => {
    const step = stepOfRow(row);
    if (step === null) return null;
    return (
      <StepRow key={row.key} kind={step.kind} row={rowOf(step, settled, waiting)}
        expanded={isExpanded(row.key)} onToggle={() => toggleRow(row.key)} />
    );
  });

  // 单行组无组头平铺（段头是组级语汇，单行无组可陈）
  const single = rows.length <= 1;
  return (
    <section className="uw-step-group">
      {!single && (
        <button type="button" className="uw-step-group-head" aria-expanded={open}
          data-status={status} onClick={onToggle}>
          {open ? <IconChevronDown className="uw-step-chevron" /> : <IconChevronRight className="uw-step-chevron" />}
          <span className="uw-step-group-title">
            {status}
            {countText !== "" && <span className="uw-step-group-counts"> · {countText}</span>}
          </span>
        </button>
      )}
      {(single || open) && <div className="uw-step-rows" ref={followRef}>{renderRows()}</div>}
    </section>
  );
}
