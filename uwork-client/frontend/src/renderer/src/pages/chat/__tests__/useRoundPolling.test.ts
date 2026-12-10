// useRoundPolling（保留项）：可见轮轮询、旧 state_version 丢弃、closed 停轮询、
// 权威 expires_at 上抛；等版本重复响应不重复上抛（复审 P2-5）。

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeRoundSummary, useRoundPolling } from "../useRoundPolling";
import type { RoundSummary } from "../model";

function summaryBody(version: number): Record<string, unknown> {
  return { status: "open", state_version: version, next_poll_after_ms: 1000 };
}

describe("useRoundPolling 版本门", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("同 state_version 重复响应不上抛 onSummary", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: summaryBody(2) })
      .mockResolvedValue({ status: 200, body: summaryBody(2) });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({ sessionId: "s-1", replyId: "r-1", enabled: true, onSummary }));

    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(onSummary).toHaveBeenCalledTimes(1);
    expect(onSummary.mock.calls[0]?.[0]).toMatchObject({ state_version: 2 });

    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(onSummary).toHaveBeenCalledTimes(1); // 等版本重复不上抛
  });

  it("同 state_version 但计时变化仍上抛（计时写不递增版本）", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn()
      .mockResolvedValueOnce({
        status: 200,
        body: { ...summaryBody(2), worked_ms: 0, segment_started_at: "2026-12-07T10:00:00Z" },
      })
      .mockResolvedValue({
        status: 200,
        body: { ...summaryBody(2), worked_ms: 4_200, segment_started_at: null },
      });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({ sessionId: "s-1", replyId: "r-1", enabled: true, onSummary }));

    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(onSummary).toHaveBeenCalledTimes(2);
    expect(onSummary.mock.calls[1]?.[0]).toMatchObject({
      state_version: 2, worked_ms: 4_200, segment_started_at: null,
    });
  });

  it("新 state_version 仍正常上抛（首拍保留）", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: summaryBody(1) })
      .mockResolvedValue({ status: 200, body: summaryBody(3) });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({ sessionId: "s-1", replyId: "r-1", enabled: true, onSummary }));

    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    await act(async () => { await vi.runOnlyPendingTimersAsync(); });
    expect(onSummary).toHaveBeenCalledTimes(2);
    expect(onSummary.mock.calls[1]?.[0]).toMatchObject({ state_version: 3 });
  });
});

describe("useRoundPolling 轮次契约", () => {
  let getRound: ReturnType<typeof vi.fn>;

  function harness({ replyId = "r-1", enabled = true, onSummary, stub }: {
    replyId?: string | null; enabled?: boolean; onSummary?: (summary: RoundSummary) => void;
    stub?: (getRound: ReturnType<typeof vi.fn>) => void;
  }): void {
    getRound = vi.fn();
    stub?.(getRound); // 渲染前落桩：effect 同步发起首次轮询
    vi.stubGlobal("uwork", { chat: { getRound } });
    renderHook(() => useRoundPolling({
      sessionId: "s-1", replyId, enabled, onSummary: onSummary ?? (() => {}),
    }));
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  const cloudBody = (version: number, overrides: Record<string, unknown> = {}) => ({
    status: 200,
    body: {
      reply_id: "r-1", status: "open", state_version: version, version_source: "cloud",
      observed_credits: "1.2", accrued_credits: "1.2", settled_credits: "0",
      platform_covered_credits: "0", effective_balance: "88", effective_quota: null,
      precision_summary: "estimated", expires_at: "2026-11-30T10:00:00Z",
      next_poll_after_ms: 1000, ...overrides,
    },
  });

  it("可见轮轮询并把权威 summary 上抛（expires_at 回填数据源）", async () => {
    const onSummary = vi.fn();
    harness({ onSummary, stub: (g) => { g.mockResolvedValue(cloudBody(1)); } });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(onSummary).toHaveBeenCalledWith(expect.objectContaining({
      reply_id: "r-1", state_version: 1, expires_at: "2026-11-30T10:00:00Z",
    }));
  });

  it("旧 state_version 响应忽略，不回填", async () => {
    const onSummary = vi.fn();
    harness({
      onSummary,
      stub: (g) => {
        g.mockResolvedValueOnce(cloudBody(5)).mockResolvedValueOnce(cloudBody(3)); // 旧版本
      },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(onSummary).toHaveBeenCalledTimes(1);
    expect(onSummary.mock.calls[0]?.[0]).toMatchObject({ state_version: 5 });
  });

  it("closed 且结束时间已拿到后不再轮询；失败不推断终态", async () => {
    harness({
      stub: (g) => {
        g.mockResolvedValueOnce(cloudBody(2, {
          status: "closed", next_poll_after_ms: null, terminal_at: "2026-12-09T03:00:00+00:00",
        })).mockRejectedValueOnce(new Error("offline"));
      },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(getRound).toHaveBeenCalledTimes(1); // 终态＋结束时间齐备：不再轮询，失败也不继续
  });

  it("enabled=false 不发请求", async () => {
    harness({ enabled: false, stub: (g) => { g.mockResolvedValue(cloudBody(1)); } });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(getRound).not.toHaveBeenCalled();
  });

  it("normalizeRoundSummary 对错误体/未知形返回 null（不推断）", () => {
    expect(normalizeRoundSummary("r-1", { detail: "not found" })).toBeNull();
    expect(normalizeRoundSummary("r-1", { status: "open", state_version: "x" })).toMatchObject({
      status: "open", state_version: 0, version_source: "local",
    });
  });
});


describe("轮读归一化必须保真结束时间（B1）", () => {
  it("归一化结果携带 terminal_at（真实终态时间不得在归一化层丢失）", () => {
    const summary = normalizeRoundSummary("r-1", {
      status: "closed", state_version: 7, local_version: 12,
      terminal_at: "2026-12-09T03:00:00+08:00",
    });
    expect(summary).not.toBeNull();
    expect(summary?.terminal_at).toBe("2026-12-09T03:00:00+08:00");
  });

  it("非终态轮 terminal_at 为 null（不伪造结束时间）", () => {
    const summary = normalizeRoundSummary("r-1", {
      status: "open", state_version: 3, local_version: 4, terminal_at: null,
    });
    expect(summary?.terminal_at).toBeNull();
  });
});

describe("终态补拉（W7：轮询窗口必须与 footer 重叠）", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** 已 closed 但结束时间还没落库的回包（内核 REPLY_END 先于封账）。 */
  function closedBody(terminalAt: string | null): Record<string, unknown> {
    return {
      status: "closed", state_version: 3, local_version: 7, run_state: "terminal",
      finished_reason: "completed", stop_reason: null,
      worked_ms: 1200, segment_started_at: null, terminal_at: terminalAt, monitor: null,
    };
  }

  it("已 closed 但缺 terminal_at：不得一次就停，须继续轮询到拿到结束时间", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: closedBody(null) })
      .mockResolvedValue({ status: 200, body: closedBody("2026-12-09T03:00:00+00:00") });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({
      sessionId: "s-1", replyId: "r-1", enabled: true, onSummary,
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(onSummary.mock.calls[0]?.[0]).toMatchObject({ terminal_at: null });
    expect(getRound).toHaveBeenCalledTimes(1);

    // 若「closed 即停」，此处不会再有第二次读，结束时间永远拿不到
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(getRound.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(onSummary.mock.calls.at(-1)?.[0]).toMatchObject({
      terminal_at: "2026-12-09T03:00:00+00:00",
    });
  });

  it("仅 terminal_at 后到（版本与计时都不变）也必须上抛，不得整包丢弃", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn()
      .mockResolvedValueOnce({ status: 200, body: closedBody(null) })
      .mockResolvedValue({ status: 200, body: closedBody("2026-12-09T03:00:00+00:00") });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({
      sessionId: "s-1", replyId: "r-1", enabled: true, onSummary,
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    // 第二拍回包只有 terminal_at 变了；变更检测键不含它就会被丢弃
    expect(onSummary.mock.calls.some((call) => call[0].terminal_at === "2026-12-09T03:00:00+00:00"))
      .toBe(true);
  });

  it("拿到结束时间后停止调度（不无限轮询）", async () => {
    vi.useFakeTimers();
    const getRound = vi.fn().mockResolvedValue({
      status: 200, body: closedBody("2026-12-09T03:00:00+00:00"),
    });
    vi.stubGlobal("uwork", { chat: { getRound } });
    const onSummary = vi.fn();
    renderHook(() => useRoundPolling({
      sessionId: "s-1", replyId: "r-1", enabled: true, onSummary,
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const afterFirst = getRound.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(getRound.mock.calls.length).toBe(afterFirst);
  });
});
