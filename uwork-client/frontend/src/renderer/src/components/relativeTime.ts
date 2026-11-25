/** 会话行相对时间（client-ui §5）。 */
export function relativeTime(value: string, now: Date = new Date()): string {
  if (value === "") return "时间未知";
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return "时间未知";
  const elapsed = now.getTime() - time.getTime();
  if (elapsed < 60_000) return "刚刚";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}分钟前`;
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(time)) / 86_400_000);
  if (days === 0) return `${Math.floor(elapsed / 3_600_000)}小时前`;
  if (days === 1) return "昨天";
  if (days < 7) return `${days}天前`;
  const pad = (part: number) => String(part).padStart(2, "0");
  const month = pad(time.getMonth() + 1);
  const date = pad(time.getDate());
  return time.getFullYear() === now.getFullYear() ? `${month}-${date}` : `${time.getFullYear()}-${month}-${date}`;
}
