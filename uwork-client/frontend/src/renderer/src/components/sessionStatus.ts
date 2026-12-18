import type { SidebarSessionView } from "../api";

export type RowStatusMarker = "spinner" | "waiting" | "completed" | "failed";

const FAILED_TERMINALS: ReadonlySet<string> = new Set([
  "failed", "interrupted", "stopped", "expired",
]);

/** 行尾状态槽优先级（client-ui §2）：运行/发送中→转圈；等待确认→橙点；未查看终态→绿/红点；已查看不显示。 */
export function rowStatusMarker(
  session: Pick<SidebarSessionView, "status" | "unread" | "last_terminal_state">,
): RowStatusMarker | null {
  if (session.status === "sending" || session.status === "running") return "spinner";
  if (session.status === "awaiting_confirmation") return "waiting";
  if (session.unread !== true) return null;
  if (session.last_terminal_state === "completed") return "completed";
  if (session.last_terminal_state !== null && session.last_terminal_state !== undefined
    && FAILED_TERMINALS.has(session.last_terminal_state)) return "failed";
  return null;
}

/** 详情卡内的状态点：三态都带点（idle 用中性点），配色与侧栏状态点同源 */
export function sessionStatusDotClass(status: SidebarSessionView["status"]): string {
  if (status === "sending") return "uw-session-status uw-session-status-sending";
  if (status === "running") return "uw-session-status uw-session-status-running";
  if (status === "awaiting_confirmation") return "uw-session-status uw-session-status-waiting";
  if (status === "failed") return "uw-session-status uw-session-status-failed";
  return "uw-session-status uw-session-status-idle";
}
