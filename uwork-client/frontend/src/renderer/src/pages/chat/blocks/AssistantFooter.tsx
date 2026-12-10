/** 消息外下方 footer 与活动指示（W7b/W9；设计 §11.17.8、client-ui §5）。

- 活动指示只按真实事件阶段派生（排队/准备/思考/生成回答/执行工具/等待/断线），
  无事实为中性「处理中」，不定时轮换同义词伪造活动；等待静态、终态移除；
- 每条 LLM 消息（成功/失败/取消/历史）都有 footer：有模型正文可复制，
  终态操作由 ChatView 按「最新可重发终态」注入，结束时间取同 reply 的 terminal_at；
- 等待与运行态不显示结束时间；终态缺记录时明示「结束时间未记录」，不以页面时间代填。
*/

import { useContext, useEffect, useRef, useState } from "react";
import { CopyOutlined } from "@ant-design/icons";
import { Button, Typography } from "antd";
import { terminalUserText } from "../model";
import type { ChatBlock, ChatItem } from "../model";
import { formatDateTime, parseTimestamp } from "../../../format/datetime";
import { EditGateContext, isTerminalLifecycle } from "./chatGate";
import type { TerminalActions } from "./Blocks";

/** 领域进行中生命周期（消息与轮记录同源取或）。 */
const ACTIVE_LIFECYCLES = new Set([
  "running", "awaiting_permission", "awaiting_external_result", "waiting_admission", "resumed", "draft",
]);

/** 终态操作（重试/编辑后重发/核对/重新核对）；由 ChatView 按最新终态注入。 */
function TerminalActionsRow({ actions }: { actions: TerminalActions }) {
  const editLocked = useContext(EditGateContext);
  if (actions.onReconcile !== undefined) {
    return (
      <div className="uw-chat-terminal-actions">
        <Button type="link" size="small" disabled={editLocked} onClick={actions.onReconcile}>
          核对
        </Button>
      </div>
    );
  }
  if (actions.onRecheck !== undefined) {
    return (
      <div className="uw-chat-terminal-actions">
        <Button type="link" size="small" disabled={editLocked} onClick={actions.onRecheck}>
          重新核对
        </Button>
      </div>
    );
  }
  if (!actions.retryable) return null;
  return (
    <div className="uw-chat-terminal-actions">
      <Button type="link" size="small" disabled={editLocked} onClick={actions.onRetry}>
        重试
      </Button>
      <Button type="link" size="small" disabled={editLocked} onClick={actions.onEdit}>
        编辑后重发
      </Button>
    </div>
  );
}

export interface AssistantExtras {
  lifecycle: string;
  /** 发送受理后 5 秒未开轮的可见阶段（裁定 7）。 */
  pendingStage?: "queued" | "preparing" | "thinking";
  /** 净执行时长（五轮反馈）：轮读权威基线＋当前段起点（live tick 在 StepGroup 内合成）。 */
  workedMs?: number;
  segmentStartedAt?: string | null;
  /** 同 reply 本地终态时刻（§8.17.1）；非终态或未记录为 null，结束时间唯一来源。 */
  terminalAt?: string | null;
}

/** 模型正文（仅 text 块）：复制与「有无最终正文」判定都只认模型输出，不含思考/工具/系统说明。 */
export function modelBodyTextOf(blocks: ChatBlock[]): string {
  return blocks.map((block) => (block.type === "text" ? block.markdown : "")).join("").trim();
}

/** 轮次是否进行中（消息 lifecycle 与轮记录 lifecycle 同源取或）。 */
export function runningOf(item: ChatItem, extras?: AssistantExtras): boolean {
  return ACTIVE_LIFECYCLES.has(item.lifecycle) || extras?.lifecycle === "running";
}

export interface ActivityPhase {
  key: "queued" | "preparing" | "thinking" | "text" | "tool" | "waiting" | "disconnected" | "neutral";
  label: string;
  /** 等待/断线为静态（不播放执行动画）。 */
  waiting: boolean;
}

/**
 * 活动阶段只按真实事实派生（W9）：等待、断线、排队、思考、生成回答、执行工具；
 * 无事实时为中性「处理中」，不定时轮换同义词伪造活动。终态返回 null（指示移除）。
 */
export function activityPhaseOf(item: ChatItem, extras?: AssistantExtras): ActivityPhase | null {
  if (!runningOf(item, extras)) return null;
  if (item.transport === "offline") return { key: "disconnected", label: "连接已断开", waiting: true };
  if (item.transport === "reconnecting") return { key: "disconnected", label: "连接中断，正在重连…", waiting: true };
  if (item.lifecycle === "awaiting_permission") return { key: "waiting", label: "等待工具确认", waiting: true };
  if (item.lifecycle === "awaiting_external_result") return { key: "waiting", label: "等待你的回答", waiting: true };
  if (item.lifecycle === "waiting_admission") return { key: "waiting", label: "等待可用名额", waiting: true };
  const stage = extras?.pendingStage;
  if (stage === "queued") return { key: "queued", label: "排队中", waiting: false };
  if (stage === "preparing") return { key: "preparing", label: "准备工具与连接器", waiting: false };
  if (stage === "thinking") return { key: "thinking", label: "思考中", waiting: false };
  const last = item.blocks[item.blocks.length - 1];
  if (last?.type === "tool" && !["success", "error", "denied", "interrupted"].includes(last.state)) {
    return { key: "tool", label: "正在执行工具", waiting: false };
  }
  if (last?.type === "text" && last.stream_state === "streaming") {
    return { key: "text", label: "正在生成回答", waiting: false };
  }
  if (last?.type === "thinking" && last.stream_state === "streaming") {
    return { key: "thinking", label: "正在思考", waiting: false };
  }
  return { key: "neutral", label: "处理中", waiting: false };
}

/** 结束时间展示（YYYY-MM-DD HH:mm；悬停给完整时刻）；未记录如实标注，不以页面时间代填。 */
export function endTimeOf(value: string | null | undefined): { text: string; title: string } | null {
  if (value === undefined || value === null || value === "") return null;
  const date = parseTimestamp(value);
  if (date === null) return null;
  const pad = (part: number): string => String(part).padStart(2, "0");
  return {
    text: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`,
    title: formatDateTime(date),
  };
}

/** 系统结束说明事实（W7a）：仅轮真实终止且无模型最终正文时给出；否则 null。 */
export function systemEndOf(
  item: ChatItem,
  extras?: AssistantExtras,
): { reason: string; time: { text: string; title: string } | null } | null {
  if (!isTerminalLifecycle(item.lifecycle) || modelBodyTextOf(item.blocks) !== "") return null;
  return {
    reason: terminalUserText(item.lifecycle, item.terminal?.stop_reason),
    time: endTimeOf(extras?.terminalAt),
  };
}

/**
 * 消息外下方 footer（W7b/W9）：活动指示（仅进行中）＋正文复制＋适用操作＋真实结束时间。
 * 等待与运行态不显示结束时间；终态缺记录时明示「结束时间未记录」。
 */
export function AssistantFooter({ item, extras, terminalActions }: {
  item: ChatItem;
  extras?: AssistantExtras;
  terminalActions?: TerminalActions;
}) {
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
  }, []);
  const phase = activityPhaseOf(item, extras);
  const bodyText = modelBodyTextOf(item.blocks);
  const terminal = isTerminalLifecycle(item.lifecycle);
  const endTime = terminal ? endTimeOf(extras?.terminalAt) : null;
  const copy = (): void => {
    const done = (ok: boolean): void => {
      setCopyFailed(!ok);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyFailed(false), 2000);
    };
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      navigator.clipboard.writeText(bodyText).then(() => done(true), () => done(false));
      return;
    }
    done(false);
  };
  return (
    <div className="uw-chat-assistant-footer">
      {phase !== null && (
        <span className="uw-chat-activity" role="status" data-phase={phase.key}>
          <span className={`uw-chat-turn-dot ${phase.waiting ? "is-muted" : "is-running"}`} aria-hidden="true" />
          <span className="uw-chat-activity-text">{phase.label}</span>
        </span>
      )}
      <div className="uw-chat-footer-row">
        {bodyText !== "" && (
          <button type="button" className="uw-chat-user-action" title="复制" aria-label="复制回复" onClick={copy}>
            <CopyOutlined />
          </button>
        )}
        {copyFailed && (
          <Typography.Text type="secondary" role="status" className="uw-chat-copy-failed">
            复制失败，请重试
          </Typography.Text>
        )}
        {terminalActions !== undefined && <TerminalActionsRow actions={terminalActions} />}
        {terminal && (
          <span className="uw-chat-end-time" title={endTime?.title ?? "本轮未记录结束时刻"}>
            {endTime === null ? "结束时间未记录" : endTime.text}
          </span>
        )}
      </div>
    </div>
  );
}

