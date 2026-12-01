// Task 12 红测：轮次账本视图全状态＋version_source 明示；useRoundPolling 仅可见轮、
// 旧 state_version 丢弃、closed 停轮询、权威 expires_at 上抛。

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoundSummaryView } from "../RoundSummary";
import { normalizeRoundSummary, useRoundPolling } from "../useRoundPolling";
import type { RoundSummary } from "../model";

const BASE: RoundSummary = {
  reply_id: "r-1", status: "open", state_version: 3, version_source: "cloud",
  observed_credits: "1.2", accrued_credits: "1.2", settled_credits: "0",
  platform_covered_credits: "0", effective_balance: "88", effective_quota: null,
  precision_summary: "estimated", expires_at: null, next_poll_after_ms: null,
};

describe("RoundSummaryView", () => {
  it("七态全渲染且 version_source/state_version 明示，无消耗明细链接", () => {
    const { rerender } = render(<RoundSummaryView summary={BASE} />);
    expect(screen.getByRole("status")).toHaveTextContent("计费中");
    expect(screen.getByRole("status")).toHaveTextContent("云端版本 #3");
    for (const [status, text] of [
      ["closing", "正在收尾"],
      ["closed", "本轮合计"],
      ["nonbillable", "不计费"],
      ["admission_rejected", "未获准入"],
      ["syncing", "核对云端账本"],
      ["error", "无法读取"],
    ] as const) {
      rerender(<RoundSummaryView summary={{ ...BASE, status }} />);
      expect(screen.getByRole("status")).toHaveTextContent(text);
    }
    expect(screen.queryByText(/消耗明细/)).toBeNull();
  });

  it("closing 态提供刷新；precision mixed 有独立提示", () => {
    const onRefresh = vi.fn();
    render(<RoundSummaryView summary={{ ...BASE, status: "closing", precision_summary: "mixed" }}
      onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole("button", { name: "刷新轮次状态" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("部分明细仍为估算");
  });
});

describe("useRoundPolling", () => {
  let getRound: ReturnType<typeof vi.fn>;

  function harness({ replyId = "r-1", enabled = true, onSummary, stub }: {
    replyId?: string | null; enabled?: boolean; onSummary?: (summary: RoundSummary) => void;
    stub?: (getRound: ReturnType<typeof vi.fn>) => void;
  }): void {
    getRound = vi.fn();
    stub?.(getRound); // 渲染前落桩：effect 同步发起首次轮询
    vi.stubGlobal("uwork", { chat: { getRound } });
    function Probe(): null {
      useRoundPolling({ sessionId: "s-1", replyId, enabled, onSummary: onSummary ?? (() => {}) });
      return null;
    }
    render(<Probe />);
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

  it("closed 后不再轮询；失败不推断终态", async () => {
    harness({
      stub: (g) => {
        g.mockResolvedValueOnce(cloudBody(2, { status: "closed", next_poll_after_ms: null }))
          .mockRejectedValueOnce(new Error("offline"));
      },
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(getRound).toHaveBeenCalledTimes(1); // closed 不轮询，失败也不继续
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
