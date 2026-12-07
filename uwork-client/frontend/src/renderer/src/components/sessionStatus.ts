import type { SidebarSessionView } from "../api";

export function sessionStatusClass(status: SidebarSessionView["status"]): string {
  if (status === "sending") return "uw-session-status uw-session-status-sending";
  if (status === "running") return "uw-session-status uw-session-status-running";
  if (status === "awaiting_confirmation") return "uw-session-status uw-session-status-waiting";
  if (status === "failed") return "uw-session-status uw-session-status-failed";
  return "";
}

/** 详情卡内的状态点：三态都带点（idle 用中性点），配色与侧栏状态点同源 */
export function sessionStatusDotClass(status: SidebarSessionView["status"]): string {
  if (status === "sending") return "uw-session-status uw-session-status-sending";
  if (status === "running") return "uw-session-status uw-session-status-running";
  if (status === "awaiting_confirmation") return "uw-session-status uw-session-status-waiting";
  if (status === "failed") return "uw-session-status uw-session-status-failed";
  return "uw-session-status uw-session-status-idle";
}
