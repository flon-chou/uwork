import type { SidebarSessionView } from "../api";

export function sessionStatusClass(status: SidebarSessionView["status"]): string {
  if (status === "running") return "uw-session-status uw-session-status-running";
  if (status === "awaiting_confirmation") return "uw-session-status uw-session-status-waiting";
  return "";
}
