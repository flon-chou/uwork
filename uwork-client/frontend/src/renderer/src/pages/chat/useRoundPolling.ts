/** 当前可见轮轮询（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §12.2/§12.4）。

- 仅当前可见聊天轮轮询（enabled 由调用方按「该 reply 是可见最新轮＋未收口」给出）；
- 旧 state_version 响应忽略；离线/失败不推断 completed/expired（§12.2）；
- closed 后不再轮询；open/closing 按 next_poll_after_ms 调度，缺省用兜底间隔；
- 权威 expires_at 经 onSummary 上抛，由调用方回填同 reply 的 PermissionBlock。
*/

import { useEffect, useRef } from "react";
import type { RoundSummary } from "./model";

const DEFAULT_POLL_MS = 4000;

/** 内核聚合读响应 → RoundSummary（缺字段兜零值；不改判 status）。 */
export function normalizeRoundSummary(replyId: string, body: Record<string, unknown>): RoundSummary | null {
  const status = body.status;
  if (typeof status !== "string"
    || !["syncing", "open", "closing", "closed", "nonbillable", "admission_rejected", "error"].includes(status)) {
    return null; // 非 RoundSummary 形（错误体等）：不推断
  }
  const version = body.state_version;
  const amount = (key: string): string | number => {
    const value = body[key];
    return typeof value === "string" || typeof value === "number" ? value : "0";
  };
  const precision = body.precision_summary;
  const nextPoll = body.next_poll_after_ms;
  return {
    reply_id: typeof body.reply_id === "string" && body.reply_id !== "" ? body.reply_id : replyId,
    status: status as RoundSummary["status"],
    execution_state: typeof body.execution_state === "string"
      ? body.execution_state as RoundSummary["execution_state"]
      : undefined,
    state_version: typeof version === "number" ? version : 0,
    version_source: body.version_source === "cloud" ? "cloud" : "local",
    observed_credits: amount("observed_credits"),
    accrued_credits: amount("accrued_credits"),
    settled_credits: amount("settled_credits"),
    platform_covered_credits: amount("platform_covered_credits"),
    effective_balance: amount("effective_balance"),
    effective_quota: (typeof body.effective_quota === "string" || typeof body.effective_quota === "number")
      ? body.effective_quota
      : null,
    precision_summary: precision === "final" || precision === "estimated" || precision === "mixed"
      ? precision
      : "unknown",
    expires_at: typeof body.expires_at === "string" ? body.expires_at : null,
    next_poll_after_ms: typeof nextPoll === "number" ? nextPoll : null,
    worked_ms: typeof body.worked_ms === "number" ? body.worked_ms : 0,
    segment_started_at: typeof body.segment_started_at === "string" ? body.segment_started_at : null,
    local_version: typeof body.local_version === "number" ? body.local_version : 0,
    run_state: typeof body.run_state === "string" ? body.run_state : "",
    finished_reason: typeof body.finished_reason === "string" ? body.finished_reason : "",
    stop_reason: typeof body.stop_reason === "string" ? body.stop_reason : null,
    monitor: typeof body.monitor === "object" && body.monitor !== null
      ? body.monitor as RoundSummary["monitor"]
      : null,
  };
}

export interface RoundPollingInput {
  sessionId: string | null;
  replyId: string | null;
  /** 仅当前可见轮＋未收口轮为 true；false 即停止轮询。 */
  enabled: boolean;
  onSummary: (summary: RoundSummary) => void;
}

export function useRoundPolling({ sessionId, replyId, enabled, onSummary }: RoundPollingInput): void {
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;

  useEffect(() => {
    if (!enabled || sessionId === null || replyId === null) return;
    const lastVersionRef = { current: -1 };
    // 计时写不递增 local_version/state_version：同版本但计时变化也要上抛。
    const lastTimingRef = { current: "" };
    let timer: number | null = null;
    let disposed = false;

    const schedule = (delay: number): void => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = window.setTimeout(() => { void poll(); }, delay);
    };

    const poll = async (): Promise<void> => {
      if (disposed || document.visibilityState !== "visible") {
        // 不可见轮推迟到下个窗口（§12.2 仅当前可见轮）
        schedule(DEFAULT_POLL_MS);
        return;
      }
      let summary: RoundSummary | null = null;
      try {
        const result = await window.uwork.chat.getRound(sessionId, replyId);
        if (result.status === 200) {
          const body = (typeof result.body === "object" && result.body !== null
            ? result.body : {}) as Record<string, unknown>;
          const normalized = normalizeRoundSummary(replyId, body);
          const timingKey = normalized === null
            ? ""
            : `${normalized.worked_ms ?? 0}:${normalized.segment_started_at ?? ""}`;
          if (normalized !== null
              && (normalized.state_version > lastVersionRef.current
                  || timingKey !== lastTimingRef.current)) {
            lastVersionRef.current = normalized.state_version; // 旧 state_version 响应忽略
            lastTimingRef.current = timingKey;
            summary = normalized;
          }
        }
      } catch {
        // 离线/失败不推断 completed/expired（§12.2），按兜底间隔续试
      }
      if (disposed) return;
      if (summary !== null) {
        onSummaryRef.current(summary);
        if (summary.status === "closed") return; // closed 后停止调度
        schedule(summary.next_poll_after_ms !== null && summary.next_poll_after_ms > 0
          ? summary.next_poll_after_ms
          : DEFAULT_POLL_MS);
        return;
      }
      schedule(DEFAULT_POLL_MS);
    };

    void poll();
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, replyId, sessionId]);
}
