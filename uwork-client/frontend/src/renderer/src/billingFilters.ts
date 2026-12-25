/** 计费页筛选与来源分组展示辅助（§5.14；日期结束日转换为下一日零点，带时区 ISO）。 */

export const BILLING_PAGE_SIZES = [5, 10, 20, 50, 100] as const;
export const BILLING_DEFAULT_PAGE_SIZE = BILLING_PAGE_SIZES[0];

export function parsePage(value: string | null): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

export function parseSize(value: string | null): number {
  const parsed = Number(value);
  return (BILLING_PAGE_SIZES as readonly number[]).includes(parsed) ? parsed : BILLING_DEFAULT_PAGE_SIZE;
}

function parseDate(value: string | null): Date | null {
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 本地日期起点 → 带时区 ISO（from 含）。 */
export function dateStartIso(value: string | null): string | undefined {
  const date = parseDate(value);
  return date === null ? undefined : date.toISOString();
}

/** 本地日期结束日 → 下一日零点带时区 ISO（to 不含）。 */
export function dateEndExclusiveIso(value: string | null): string | undefined {
  const date = parseDate(value);
  if (date === null) return undefined;
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export function sourceGroupLabel(group: string): string {
  switch (group) {
    case "plan_purchase": return "套餐基础";
    case "plan_bonus": return "套餐赠送";
    case "trial": return "体验积分";
    default: return "其他";
  }
}

export function roundKindLabel(kind: string): string {
  return kind === "auxiliary" ? "辅助轮" : "主轮";
}

export function roundPrecisionLabel(precision: string): string {
  switch (precision) {
    case "final": return "最终实测";
    case "estimated": return "在途估算";
    case "mixed": return "混合精度";
    default: return "精度未知";
  }
}

export function orderStatusLabel(status: string): string {
  switch (status) {
    case "created": return "待支付";
    case "paid": return "已支付";
    case "closed": return "已关闭";
    case "payment_conflict": return "支付冲突待处理";
    case "refunding": return "退款中";
    case "refunded": return "已退款";
    default: return status;
  }
}
