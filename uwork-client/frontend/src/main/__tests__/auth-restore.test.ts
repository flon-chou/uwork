import { describe, expect, it, vi } from "vitest";
import {
  refreshPersistedSession,
  restoreAccount,
  type PersistedAuthSession,
  type SessionRefreshDeps,
} from "../auth-restore";

const session: PersistedAuthSession = {
  account_id: "account-a", email: "a@example.com", refresh_token: "refresh-old",
};

function deps(overrides: Partial<SessionRefreshDeps> = {}): SessionRefreshDeps {
  return {
    request: vi.fn().mockResolvedValue({
      status: 200,
      body: { access_token: "access-new", refresh_token: "refresh-new", expires_in: 600 },
    }),
    saveSession: vi.fn().mockResolvedValue(true),
    clearSession: vi.fn().mockResolvedValue(undefined),
    ensureKernel: vi.fn().mockResolvedValue(undefined),
    establishRuntime: vi.fn().mockResolvedValue(undefined),
    now: () => 1_000_000,
    ...overrides,
  };
}

describe("refreshPersistedSession", () => {
  it("在线刷新保存轮换令牌并按 expires_in 计算有效期", async () => {
    const d = deps();
    const result = await refreshPersistedSession(session, d, 1, () => true);
    expect(result).toMatchObject({
      kind: "refreshed", access_token: "access-new", refresh_token: "refresh-new",
      expires_at: 1_600_000, session_persistence: "encrypted",
    });
    expect(d.saveSession).toHaveBeenCalledWith({
      account_id: "account-a", email: "a@example.com", refresh_token: "refresh-new",
    });
  });

  it("刷新响应更新并持久化最新显示名", async () => {
    const d = deps({
      request: vi.fn().mockResolvedValue({
        status: 200,
        body: {
          access_token: "access-new", refresh_token: "refresh-new", expires_in: 600,
          display_name: "新名称",
        },
      }),
    });
    const result = await refreshPersistedSession(
      { ...session, display_name: "旧名称" }, d, 1, () => true,
    );
    expect(result).toMatchObject({ kind: "refreshed", display_name: "新名称" });
    expect(d.saveSession).toHaveBeenCalledWith({
      account_id: "account-a", email: "a@example.com", refresh_token: "refresh-new",
      display_name: "新名称",
    });
  });

  it("5xx 与网络故障保留会话并返回 unavailable", async () => {
    for (const request of [
      vi.fn().mockResolvedValue({ status: 500, body: {} }),
      vi.fn().mockRejectedValue(new Error("offline")),
    ]) {
      const d = deps({ request });
      const result = await refreshPersistedSession(session, d, 1, () => true);
      expect(result.kind).toBe("unavailable");
      expect(d.clearSession).not.toHaveBeenCalled();
      expect(d.saveSession).not.toHaveBeenCalled();
    }
  });

  it("明确 401 才清会话并返回 logged_out", async () => {
    const d = deps({ request: vi.fn().mockResolvedValue({ status: 401, body: {} }) });
    const result = await refreshPersistedSession(session, d, 1, () => true);
    expect(result.kind).toBe("unauthenticated");
    expect(d.clearSession).toHaveBeenCalledTimes(1);
  });

  it("generation 失效的迟到响应不落盘、不返回新令牌", async () => {
    const d = deps();
    const result = await refreshPersistedSession(session, d, 1, () => false);
    expect(result.kind).toBe("stale");
    expect(d.saveSession).not.toHaveBeenCalled();
  });

  it("已失效会话不发起刷新请求，避免旧恢复在退出或切号后继续交易", async () => {
    const d = deps();
    const result = await refreshPersistedSession(session, d, 1, () => false);
    expect(result.kind).toBe("stale");
    expect(d.request).not.toHaveBeenCalled();
    expect(d.saveSession).not.toHaveBeenCalled();
    expect(d.clearSession).not.toHaveBeenCalled();
  });

  it("安全存储不可用时仅本次登录有效，不降明文", async () => {
    const d = deps({ saveSession: vi.fn().mockResolvedValue(false) });
    const result = await refreshPersistedSession(session, d, 1, () => true);
    expect(result).toMatchObject({ kind: "refreshed", session_persistence: "memory_only" });
  });

  it("已失效会话的 401 清理不执行，避免误删新会话凭据", async () => {
    const clearSession = vi.fn().mockResolvedValue(undefined);
    const d = deps({
      request: vi.fn().mockResolvedValue({ status: 401, body: {} }),
      clearSession,
    });
    const result = await refreshPersistedSession(session, d, 1, () => false);
    expect(result.kind).toBe("stale");
    expect(clearSession).not.toHaveBeenCalled();
  });

  it("落盘成功也更新内存最新 refresh 来源，不依赖旧盘", async () => {
    const rememberSession = vi.fn();
    const d = deps({ rememberSession });
    const result = await refreshPersistedSession(session, d, 1, () => true);
    expect(result.kind).toBe("refreshed");
    expect(rememberSession).toHaveBeenCalledWith({
      account_id: "account-a",
      email: "a@example.com",
      refresh_token: "refresh-new",
    });
  });

  it("落盘抛错不丢弃已轮换凭据：按 memory_only 返回并保留新令牌到内存", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rememberSession = vi.fn();
    const d = deps({
      saveSession: vi.fn().mockRejectedValue(new Error("disk full")),
      rememberSession,
    });
    const result = await refreshPersistedSession(session, d, 1, () => true);
    expect(result).toMatchObject({
      kind: "refreshed",
      access_token: "access-new",
      refresh_token: "refresh-new",
      session_persistence: "memory_only",
    });
    expect(rememberSession).toHaveBeenCalledWith({
      account_id: "account-a",
      email: "a@example.com",
      refresh_token: "refresh-new",
    });
  });
});

describe("restoreAccount", () => {
  it("先启动内核再刷新，恢复成功返回账号展示信息", async () => {
    const calls: string[] = [];
    const d = deps({
      ensureKernel: vi.fn(async () => { calls.push("kernel"); }),
      request: vi.fn(async () => {
        calls.push("refresh");
        return { status: 200, body: { access_token: "a", refresh_token: "r", expires_in: 60, display_name: "冯工" } };
      }),
      establishRuntime: vi.fn(async () => { calls.push("runtime"); }),
    });
    const result = await restoreAccount(session, d, 1, () => true);
    expect(calls).toEqual(["kernel", "refresh", "runtime"]);
    expect(result).toMatchObject({
      restore_status: "restored", account: { account_id: "account-a", email: "a@example.com", display_name: "冯工" },
    });
  });

  it("设备身份登记失败保留错误码与 detail，供渲染层显式呈现并可重试", async () => {
    const d = deps({
      establishRuntime: vi.fn().mockRejectedValue(Object.assign(
        new Error("DEVICE_REGISTRATION_FAILED: 设备身份登记失败"),
        { code: "DEVICE_REGISTRATION_FAILED", detail: "设备身份登记失败", status: 502 },
      )),
    });
    const result = await restoreAccount(session, d, 1, () => true);

    expect(result).toMatchObject({
      restore_status: "unavailable",
      code: "DEVICE_REGISTRATION_FAILED",
      detail: "设备身份登记失败",
    });
    expect(d.clearSession).not.toHaveBeenCalled();
  });

  it("内核故障返回 unavailable 且不刷新", async () => {
    const d = deps({ ensureKernel: vi.fn().mockRejectedValue(new Error("kernel down")) });
    const result = await restoreAccount(session, d, 1, () => true);
    expect(result.restore_status).toBe("unavailable");
    expect(d.request).not.toHaveBeenCalled();
    expect(d.clearSession).not.toHaveBeenCalled();
  });
});
