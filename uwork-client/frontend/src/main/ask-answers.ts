/** AskUser 结果安全答案元数据（main 白名单；只供 UI 回执，不透传任意 metadata）。 */

export interface SafeAskAnswer {
  question: string;
  selected: string[];
  other: string | null;
}

export function safeAskAnswers(metadata: unknown): SafeAskAnswer[] | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const answers = (metadata as Record<string, unknown>).answers;
  if (!Array.isArray(answers)) return null;
  const safe: SafeAskAnswer[] = [];
  for (const item of answers) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.question !== "string" || record.question === "") continue;
    const selected = Array.isArray(record.selected)
      ? record.selected.filter((label): label is string => typeof label === "string")
      : [];
    const other = typeof record.other === "string" && record.other !== "" ? record.other : null;
    safe.push({ question: record.question, selected, other });
  }
  return safe.length > 0 ? safe : null;
}
