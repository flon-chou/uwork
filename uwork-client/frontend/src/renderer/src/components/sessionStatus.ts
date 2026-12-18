import type { SidebarSessionView } from "../api";

/** 行尾状态槽标记（client-ui §2）：运行/发送中→转圈；等待确认→橙点；未查看终态→绿/红点。 */
export type RowStatusMarker = "spinner" | "waiting" | "completed" | "failed";

/** 会话状态标记全集：行尾状态槽与「会话详情」浮窗共用同一形制（client-ui §2）。 */
export type StatusMarker = RowStatusMarker | "idle";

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

/** 五态 → 状态标记：发送中/运行中＝转圈，等待确认＝橙点，失败＝红点，空闲＝中性点。 */
export function statusMarkerOf(status: SidebarSessionView["status"]): StatusMarker {
  if (status === "sending" || status === "running") return "spinner";
  if (status === "awaiting_confirmation") return "waiting";
  if (status === "failed") return "failed";
  return "idle";
}
