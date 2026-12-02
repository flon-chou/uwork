import { afterEach, describe, expect, it, vi } from "vitest";
import {
  performLogout,
  REMOTE_REVOCATION_BUDGET_MS,
  type LogoutFlowDeps,
} from "../logout-flow";

const session = { account_id: "account-a", refresh_token: "refresh-a" };

function deps(overrides: Partial<LogoutFlowDeps> = {}): LogoutFlowDeps {
  return {
    loadSession: vi.fn().mockResolvedValue(session),
    currentAccountId: vi.fn(() => "account-a"),
    accessTokenFor: vi.fn(() => "access-a"),
    clearPersistedSession: vi.fn().mockResolvedValue(undefined),
    clearLocalState: vi.fn(),
    restartRuntime: vi.fn(),
    refreshAccessToken: vi.fn().mockResolvedValue("access-refreshed"),
    revokeRemote: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("退出登录编排", () => {
  it("先清本地，再发起后台运行时重启与远端撤销", async () => {
    const calls: string[] = [];
    const d = deps({
      clearPersistedSession: vi.fn(async () => { calls.push("clear-session"); }),
      clearLocalState: vi.fn(() => { calls.push("clear-local"); }),
      restartRuntime: vi.fn(() => { calls.push("restart-runtime"); }),
      revokeRemote: vi.fn(async () => { calls.push("remote"); return true; }),
    });

    const result = await performLogout(d);

    expect(calls).toEqual(["clear-session", "clear-local", "restart-runtime", "remote"]);
    expect(result).toEqual({ logged_out: true, remote_confirmed: true });
    expect(d.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("本地持久会话删除失败时不继续清内存或重启，异常交给调用方提示重试", async () => {
    const d = deps({
      clearPersistedSession: vi.fn().mockRejectedValue(new Error("disk denied")),
    });

    await expect(performLogout(d)).rejects.toThrow("disk denied");
    expect(d.clearLocalState).not.toHaveBeenCalled();
    expect(d.restartRuntime).not.toHaveBeenCalled();
    expect(d.revokeRemote).not.toHaveBeenCalled();
  });

  it("无有效 access 时用 refresh 换撤销令牌，仍在预算内返回", async () => {
    const d = deps({ accessTokenFor: vi.fn(() => null) });

    const result = await performLogout(d);

    expect(d.refreshAccessToken).toHaveBeenCalledWith("refresh-a");
    expect(d.revokeRemote).toHaveBeenCalledWith("access-refreshed");
    expect(result.remote_confirmed).toBe(true);
  });

  it("远端撤销超预算时返回未确认，不阻塞本地退出与运行时重启", async () => {
    vi.useFakeTimers();
    const d = deps({
      revokeRemote: vi.fn(() => new Promise<boolean>(() => {})),
    });

    const pending = performLogout(d);
    await vi.advanceTimersByTimeAsync(REMOTE_REVOCATION_BUDGET_MS);
    const result = await pending;

    expect(result).toEqual({ logged_out: true, remote_confirmed: false });
    expect(d.clearLocalState).toHaveBeenCalledWith("account-a");
    expect(d.restartRuntime).toHaveBeenCalledTimes(1);
  });

  it("无持久会话但仍有内存 access 时也撤销远端会话", async () => {
    const d = deps({ loadSession: vi.fn().mockResolvedValue(null) });

    const result = await performLogout(d);

    expect(d.clearLocalState).toHaveBeenCalledWith("account-a");
    expect(d.restartRuntime).toHaveBeenCalledTimes(1);
    expect(d.revokeRemote).toHaveBeenCalledWith("access-a");
    expect(result.remote_confirmed).toBe(true);
  });

  it("完全无会话时本地幂等完成，不发起网络撤销", async () => {
    const d = deps({
      loadSession: vi.fn().mockResolvedValue(null),
      currentAccountId: vi.fn(() => null),
      accessTokenFor: vi.fn(() => null),
    });

    const result = await performLogout(d);

    expect(result).toEqual({ logged_out: true, remote_confirmed: false });
    expect(d.clearLocalState).toHaveBeenCalledWith(null);
    expect(d.restartRuntime).toHaveBeenCalledTimes(1);
    expect(d.revokeRemote).not.toHaveBeenCalled();
  });

  it("远端异常归一为未确认，不让退出抛出", async () => {
    const d = deps({ revokeRemote: vi.fn().mockRejectedValue(new Error("offline")) });

    await expect(performLogout(d)).resolves.toEqual({
      logged_out: true,
      remote_confirmed: false,
    });
  });
});
