const pad = (value: number) => String(value).padStart(2, "0");

// 官方 naive 时间已按 UTC 规范化（§8.17.3）；兜底解析仍把无时区字符串按 UTC 解释。
const NAIVE_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/;

/** 时间唯一解析入口：无时区字符串按 UTC 解释，非法值返回 null。 */
export function parseTimestamp(value: string | Date): Date | null {
  const date = typeof value === "string"
    ? new Date(NAIVE_DATETIME.test(value) ? `${value.replace(" ", "T")}Z` : value)
    : value;
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDateTime(value: string | Date, now = new Date()): string {
  const date = parseTimestamp(value);
  if (date === null) return "时间未知";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDate(value: string | Date): string {
  const date = parseTimestamp(value);
  if (date === null) return "时间未知";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function relativeTime(value: string, now = new Date()): string {
  if (value === "") return "时间未知";
  const time = parseTimestamp(value);
  if (time === null) return "时间未知";
  const elapsed = now.getTime() - time.getTime();
  if (elapsed < 60_000) return "刚刚";
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}分钟前`;
  const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(now) - day(time)) / 86_400_000);
  if (days === 0) return `${Math.floor(elapsed / 3_600_000)}小时前`;
  if (days === 1) return "昨天";
  if (days < 7) return `${days}天前`;
  return formatDate(time);
}