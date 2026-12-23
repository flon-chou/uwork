import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    active: "acct11111111" as string | null,
    balance: "100",
    lots: [] as unknown[],
    subscriptionStatus: "active",
    periodEnd: "2027-12-30T00:00:00Z",
    expertLatest: 2,
    rateVersion: 1,
    upcoming: [] as unknown[],
    listeners: new Set<() => void>(),
    deliver: vi.fn(),
    markProcessed: vi.fn(),
  };
  return state;
});

vi.mock("../auth", () => ({
  activeAccountId: () => mocks.active,
  onActiveAccountChange: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
  authedJsonDirect: vi.fn(async (path: string) => {
    if (path === "/v1/me/balance") {
      return { status: 200, body: { balance: mocks.balance, lots: mocks.lots } };
    }
    if (path === "/v1/me/subscription") {
      return {
        status: 200,
        body: {
          id: "sub1", status: mocks.subscriptionStatus, period_end: mocks.periodEnd,
        },
      };
    }
    return { status: 404, body: {} };
  }),
  anonJsonDirect: vi.fn(async () => ({
    status: 200,
    body: { rate_version: mocks.rateVersion, upcoming: mocks.upcoming },
  })),
  kernelTicketJson: vi.fn(async (path: string) => {
    if (path === "/v1/experts") {
      return {
        status: 200,
        body: { experts: [{ expert_id: "exp1", name: "公文专家", definition_version: 1 }] },
      };
    }
    if (path === "/v1/experts/version-check") {
      return {
        status: 200,
        body: {
          changes: [{
            expert_id: "exp1", changed: mocks.expertLatest !== 1, latest_version: mocks.expertLatest,
          }],
        },
      };
    }
    return { status: 404, body: {} };
  }),
}));

vi.mock("../notifications", () => ({
  deliver: mocks.deliver,
  markNotificationProcessed: mocks.markProcessed,
}));

import { startAccountObserver, stopAccountObserver } from "../account-observer";

afterEach(() => {
  stopAccountObserver();
  vi.useRealTimers();
  vi.clearAllMocks();
  mocks.active = "acct11111111";
  mocks.balance = "100";
  mocks.expertLatest = 2;
  mocks.rateVersion = 1;
  mocks.upcoming = [];
});

describe("账号元数据观察器", () => {
  it("首次快照只建基线不通知；后续变化按事件键通知；退出停止", async () => {
    vi.useFakeTimers();
    startAccountObserver();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.markProcessed).toHaveBeenCalledWith("acct11111111", "expert-changed:exp1:2");
    expect(mocks.markProcessed).toHaveBeenCalledWith("acct11111111", "pricing:rate:1");

    mocks.balance = "0";
    mocks.expertLatest = 3;
    mocks.rateVersion = 2;
    mocks.upcoming = [{ model_id: "model-a", rate_version: 2, effective_from: "2026-12-31T00:00:00Z" }];
    await vi.advanceTimersByTimeAsync(60_001);
    const deliveredKeys = mocks.deliver.mock.calls.map((call) => call[1].key);
    expect(deliveredKeys.some((key) => String(key).startsWith("billing:balance-zero:"))).toBe(true);
    expect(deliveredKeys).toContain("expert-changed:exp1:3");
    expect(deliveredKeys).toContain("pricing:rate:2");
    expect(deliveredKeys).toContain("pricing:upcoming:model-a:2:2026-12-31T00:00:00Z");

    // 切号/退出停止：active 置空后不再检查
    mocks.active = null;
    for (const listener of mocks.listeners) listener();
    const callsBefore = mocks.deliver.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.deliver.mock.calls.length).toBe(callsBefore);
  });
});
