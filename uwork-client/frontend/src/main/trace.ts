/**
 * 主进程出站 trace（§12.3.2）：唯一生成点在主进程对内核/云端的出站调用边界；
 * 每次调用生成新 `trace_id` 并写入 `X-UWork-Trace-Id` 头。
 */

import { randomBytes } from "node:crypto";

export const TRACE_HEADER = "X-UWork-Trace-Id";
const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** 形态 `tr` + 10 位 `[a-z2-7]`（与 shared/safe-ids 的 TRACE_ID_PATTERN 同源）。 */
export function newTraceId(): string {
  const bytes = randomBytes(10);
  let id = "tr";
  for (let index = 0; index < 10; index += 1) {
    id += ALPHABET[bytes[index] % 32];
  }
  return id;
}

/** 复制原 headers（不修改入参）并覆盖写入新 trace 头。 */
export function withTraceHeader(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(TRACE_HEADER, newTraceId());
  return { ...init, headers };
}
