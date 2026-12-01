// 复审 P2-5 红测：等 state_version 的重复响应不得重复上抛 onSummary（避免重复 setMessages 渲染）。

import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRoundPolling } from "../useRoundPolling";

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
