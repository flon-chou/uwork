export const THINKING_LEVEL_OPTIONS = [
  {value: 'low', label: '低'},
  {value: 'medium', label: '中'},
  {value: 'high', label: '高'},
  {value: 'xhigh', label: '极高'},
  {value: 'max', label: '最大'},
] as const;

const LEVEL_LABELS: Record<string, string> = Object.fromEntries(
  THINKING_LEVEL_OPTIONS.map(option => [option.value, option.label]),
);

export function thinkingLevelLabel(level: string | null | undefined): string {
  if (level === null || level === undefined) return '—';
  return LEVEL_LABELS[level] ?? level;
}

export function thinkingLevelsText(levels: string[] | null | undefined): string {
  if (levels == null) return '上游未提供';
  if (levels.length === 0) return '明确无档位';
  return levels.map(level => LEVEL_LABELS[level] ?? level).join('、');
}
