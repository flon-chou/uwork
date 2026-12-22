export const ACCOUNT_KEY_PATTERN = /^[a-z2-7]{12}$/;
export const TRACE_ID_PATTERN = /^tr[a-z2-7]{10}$/;

export function isAccountKey(value: string | null | undefined): boolean {
  return value != null && ACCOUNT_KEY_PATTERN.test(value);
}

export function isTraceId(value: string | null | undefined): boolean {
  return value != null && TRACE_ID_PATTERN.test(value);
}

export function requireAccountKey(value: string | null | undefined): string {
  if (value == null) return "bootstrap";
  if (!isAccountKey(value)) throw new Error("非法账号键");
  return value;
}
