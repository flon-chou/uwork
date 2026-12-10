/** 当前可见轮轮询（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §12.2/§12.4）。

- 仅当前可见聊天轮轮询（enabled 由调用方按「该 reply 是可见最新轮＋未收口」给出）；
- 旧 state_version 响应忽略；离线/失败不推断 completed/expired（§12.2）；
- closed 后不再轮询；open/closing 按 next_poll_after_ms 调度，缺省用兜底间隔；
- 权威 expires_at 经 onSummary 上抛，由调用方回填同 reply 的 PermissionBlock。
*/

import { useEffect, useRef } from "react";
import type { RoundSummary } from "./model";
import { isTerminalLifecycle } from "./blocks/chatGate";

const DEFAULT_POLL_MS = 4000;

/**
 * 终态补读间隔：先快后稳（覆盖「REPLY_END 先 yield、内核随后封账」的提交时差），
 * 稳态后 15s 一次，既保证最终补齐又不持续高频读轮。
 */
const TERMINAL_TIME_BACKFILL_MS = [500, 1500, 4000, 15_000];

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
    // 结束时间是 footer 的唯一来源（§8.17.1）：归一化层不得丢字段，否则轮询回包会把
    // 已有真实结束时间回退为 null（合并按 local_version 整对象替换）。
    terminal_at: typeof body.terminal_at === "string" ? body.terminal_at : null,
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

/**
 * 终态补读启用判定：只对「已真实终态且本轮结束时间仍缺」的可见轮启用。
 *
 * 排除 `admission_rejected`：内核该态不写 `terminal_at`（`store.transition` 仅在
 * run_state=terminal 时落该列），补读只会空转。等待/运行态不启用——不得以渲染时刻或
 * 净耗时反算结束时间。
 */
export function needsTerminalTimeBackfill(input: {
  sessionId: string | null;
  replyId: string | null;
  lifecycle: string;
  terminalAt: string | null | undefined;
}): boolean {
  return input.sessionId !== null
    && input.replyId !== null
    && isTerminalLifecycle(input.lifecycle)
    && input.lifecycle !== "admission_rejected"
    && (input.terminalAt ?? null) === null;
}

export interface TerminalTimeBackfillInput {
  sessionId: string | null;
  replyId: string | null;
  /** 仅「轮已真实终态且 ``terminal_at`` 仍缺」为 true；拿到真实值后调用方置 false 即停。 */
  enabled: boolean;
  onSummary: (summary: RoundSummary) => void;
}

/**
 * 终态补读（W7）：内核在 `REPLY_END` **先 yield 再封账**，封账写 `terminal_at` 且不发
 * `chat_monitor_updated`；渲染层 REPLY_END 只补读一次，此刻多半仍读到 null。故终态后
 * 按 backfill 间隔继续读该轮，直到结束时间可读——不得要求用户切走再回。
 *
 * 不伪造结束时间：等待/运行态不启用；只把读到的真实 `terminal_at` 交回同一归并入口
 * （`mergeMonitorRounds` 保证已有真实值不被 null 覆盖）。
 */
export function useTerminalTimeBackfill(
  { sessionId, replyId, enabled, onSummary }: TerminalTimeBackfillInput,
): void {
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;

  useEffect(() => {
    if (!enabled || sessionId === null || replyId === null) return;
    let disposed = false;
    let timer: number | null = null;
    let attempt = 0;

    const poll = async (): Promise<void> => {
      if (disposed) return;
      try {
        const result = await window.uwork.chat.getRound(sessionId, replyId);
        if (!disposed && result.status === 200) {
          const body = (typeof result.body === "object" && result.body !== null
            ? result.body : {}) as Record<string, unknown>;
          const normalized = normalizeRoundSummary(replyId, body);
          if (normalized !== null) onSummaryRef.current(normalized);
        }
      } catch {
        // 读失败不推断终态（凭证过期等环境现象由用户侧刷新解决），按间隔续试
      }
      if (disposed) return;
      const delay = TERMINAL_TIME_BACKFILL_MS[
        Math.min(attempt, TERMINAL_TIME_BACKFILL_MS.length - 1)];
      attempt += 1;
      timer = window.setTimeout(() => { void poll(); }, delay);
    };

    void poll();
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, replyId, sessionId]);
}
