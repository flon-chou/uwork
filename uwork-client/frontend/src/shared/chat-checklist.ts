/** 执行清单安全数据形与展示口径（US-CLI-101；官方 Task 精简子集）。 */

export interface ChecklistItem {
  id: string;
  subject: string;
  state: string;
  blocks: string[];
  blocked_by: string[];
}

export const CHECKLIST_TOOL_NAMES: ReadonlySet<string> = new Set([
  "TaskCreate", "TaskList", "TaskGet", "TaskUpdate",
]);

export function isChecklistToolName(name: string): boolean {
  return CHECKLIST_TOOL_NAMES.has(name);
}

export function checklistSummaryOf(items: readonly ChecklistItem[]): {
  done: number;
  total: number;
  current: string | null;
} {
  const done = items.filter((item) => item.state === "completed").length;
  const current = items.find((item) => item.state === "in_progress")?.subject
    ?? items.find((item) => item.state === "pending")?.subject
    ?? null;
  return { done, total: items.length, current };
}

function stringListOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value): value is string => typeof value === "string");
}

function safeChecklistItem(raw: unknown): ChecklistItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : "";
  const subject = typeof record.subject === "string" ? record.subject : "";
  const state = typeof record.state === "string" ? record.state : "";
  if (id === "" || subject === "" || state === "") return null;
  return {
    id,
    subject,
    state,
    blocks: stringListOf(record.blocks),
    blocked_by: stringListOf(record.blocked_by),
  };
}

/** 清单数组安全投影：非数组→null（区分「无清单」与「合法空清单」），非法项丢弃。 */
export function safeChecklistItems(raw: unknown): ChecklistItem[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((item) => {
    const safe = safeChecklistItem(item);
    return safe === null ? [] : [safe];
  });
}
