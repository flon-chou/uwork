/** 消息外下方 footer 与活动指示（W7b/W9；设计 §11.17.8、client-ui §5）。

- 活动指示只按真实事件阶段派生（排队/准备/思考/生成回答/执行工具/等待/断线），
  无事实为中性「处理中」，不定时轮换同义词伪造活动；等待静态、终态移除；
- 唯一活动指示组件：首帧前无内容占位经官方 Bubble `loading` + `loadingRender` 承载，
  有内容后运行态位于消息末尾 footer 行内；两处同形制（原子轨道图标＋阶段文案，非纯图标）；
- 运行态（进行中/等待/断线）footer 行只显示活动指示（原子轨道图标＋阶段文案，占原复制按钮位置），
  不显示复制、结束时间与核对入口；终态才显示复制（有正文时）＋核对入口＋结束时间；
- 终态核对由 ChatView 按消息注入（重试/编辑已迁至发送框上方提示条），结束时间取同 reply 的 terminal_at；
- 终态缺记录时明示「结束时间未记录」，不以页面时间代填。
*/

import { useContext, useEffect, useRef, useState } from "react";
import { BranchesOutlined, CopyOutlined } from "@ant-design/icons";
import { Button, Tooltip, Typography } from "antd";
import { providerErrorTitle, terminalUserText } from "../model";
import type { ChatBlock, ChatItem } from "../model";
import { formatDateTime, parseTimestamp } from "../../../format/datetime";
import { EditGateContext, isTerminalLifecycle } from "./chatGate";
import type { TerminalCheckActions } from "./Blocks";
import { ActivityAtomIcon } from "./ActivityAtomIcon";

/** 领域进行中生命周期（消息与轮记录同源取或）。 */
const ACTIVE_LIFECYCLES = new Set([
  "running", "awaiting_permission", "awaiting_external_result", "waiting_admission", "resumed", "draft",
]);

/** 终态核对入口（核对/重新核对，按消息保留）；重试/编辑后重发已移至发送框上方提示条。 */
function TerminalActionsRow({ actions }: { actions: TerminalCheckActions }) {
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
  return null;
}

export interface AssistantExtras {
  lifecycle: string;
  /** 发送受理后 5 秒未开轮的可见阶段（裁定 7）。 */
  pendingStage?: "queued" | "preparing" | "thinking";
  /** 净执行时长（轮读权威值；终态耗时展示用）。 */
  workedMs?: number;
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

/** 活动指示（首帧前官方 Bubble loadingRender 与运行态 footer 共用）：原子轨道图标＋阶段文案。 */
export function ActivityIndicator({ item, extras }: {
  item: ChatItem;
  extras?: AssistantExtras;
}) {
  const phase = activityPhaseOf(item, extras);
  if (phase === null) return null;
  return (
    <span className="uw-chat-activity" role="status" data-phase={phase.key}>
      <ActivityAtomIcon running={!phase.waiting} />
      <span className="uw-chat-activity-text">{phase.label}</span>
    </span>
  );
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
  const providerError = item.lifecycle === "error" ? item.terminal?.provider_error : undefined;
  return {
    reason: providerError !== undefined
      ? `本轮失败：${providerErrorTitle(providerError)}`
      : terminalUserText(item.lifecycle, item.terminal?.stop_reason),
    time: endTimeOf(extras?.terminalAt),
  };
}

/**
 * 消息外下方 footer（W7b/W9；D4）：运行态 footer 行只显示活动指示（占复制位）；
 * 终态才显示正文复制＋核对入口＋真实结束时间（缺记录明示「结束时间未记录」）。
 */
export function AssistantFooter({ item, extras, terminalActions, onBranch, branching = false }: {
  item: ChatItem;
  extras?: AssistantExtras;
  terminalActions?: TerminalCheckActions;
  /** 分支任务入口（仅完成且有模型正文的助手消息显示；US-CLI-215）。 */
  onBranch?: () => void;
  branching?: boolean;
}) {
  const [copyFailed, setCopyFailed] = useState(false);
  const editLocked = useContext(EditGateContext);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
  }, []);
  const phase = activityPhaseOf(item, extras);
  const bodyText = modelBodyTextOf(item.blocks);
  const terminal = isTerminalLifecycle(item.lifecycle);
  const showBranch = item.lifecycle === "completed" && bodyText !== "" && onBranch !== undefined;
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
  if (phase !== null) {
    return (
      <div className="uw-chat-assistant-footer">
        <div className="uw-chat-footer-row">
          <ActivityIndicator item={item} extras={extras} />
        </div>
      </div>
    );
  }
  return (
    <div className="uw-chat-assistant-footer">
      <div className="uw-chat-footer-row">
        {bodyText !== "" && (
          <Tooltip title="复制" trigger={["hover", "focus"]}>
            <button type="button" className="uw-chat-user-action" aria-label="复制回复" onClick={copy}>
              <CopyOutlined />
            </button>
          </Tooltip>
        )}
        {showBranch && (
          <Tooltip title="从此处创建新的分支任务" trigger={["hover", "focus"]}>
            <span className="uw-chat-action-tip">
              <button
                type="button"
                className="uw-chat-user-action"
                aria-label="从此处创建新的分支任务"
                disabled={editLocked || branching}
                aria-busy={branching || undefined}
                onClick={() => { if (!branching) onBranch?.(); }}
              >
                <BranchesOutlined />
              </button>
            </span>
          </Tooltip>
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

