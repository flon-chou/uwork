import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureDeviceRegistered: vi.fn(),
  issueGatewayToken: vi.fn(),
  saveSession: vi.fn(),
  start: vi.fn(),
  pushAuthState: vi.fn(),
  request: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-test" },
  safeStorage: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    on: vi.fn(),
  },
}));
vi.mock("../device", () => ({ ensureDeviceRegistered: mocks.ensureDeviceRegistered }));
vi.mock("../kernel", () => ({
  KernelSupervisor: class {
    account = null;
    start = mocks.start;
    request = mocks.request;
    ticket = () => "kernel-ticket";
    pushAuthState = mocks.pushAuthState;
  },
}));
vi.mock("../auth-session-store", () => ({
  clearSession: vi.fn(),
  invalidateSessionWrites: vi.fn(),
  loadSession: vi.fn(async () => null),
  saveSession: mocks.saveSession,
}));
vi.mock("../gateway-token", () => ({
  decryptGatewayToken: vi.fn(async () => null),
  encryptGatewayToken: vi.fn(async () => {}),
  issueGatewayToken: mocks.issueGatewayToken,
  revokeGatewayToken: vi.fn(),
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn(async () => "cred-a") }));
vi.mock("../settings", () => ({
  loadDeviceSettings: vi.fn(() => ({})),
  saveDeviceSettings: vi.fn(),
}));
vi.mock("../human-verification", () => ({
  cancelHumanVerification: vi.fn(),
  openHumanVerificationWindow: vi.fn(),
  submitHumanVerificationToken: vi.fn(),
}));
vi.mock("../auth-restore", () => ({
  refreshPersistedSession: vi.fn(),
  restoreAccount: vi.fn(),
}));

import { activeAccountId, currentBearerToken, establishSession, onActiveAccountChange, registerAuthIpc } from "../auth";
import { clearSession, loadSession } from "../auth-session-store";
import { refreshPersistedSession, restoreAccount, type RestoreResult } from "../auth-restore";

describe("登录会话设备失败短路", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockResolvedValue(undefined);
  });

  it("登录会话持久化云端显示名", async () => {
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
    await establishSession({
      account_id: "account-a",
      email: "a@example.com",
      display_name: "冯工",
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 900,
    });
    expect(mocks.saveSession).toHaveBeenCalledWith({
      account_id: "account-a",
      email: "a@example.com",
      display_name: "冯工",
      refresh_token: "refresh",
    });
  });

  it.each(["local", "cloud", "network"])("%s 设备失败不得签发网关令牌", async (kind) => {
    mocks.ensureDeviceRegistered.mockRejectedValue(new Error(kind));

    await expect(establishSession({
      account_id: "account-a",
      email: "a@example.com",
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 900,
    })).rejects.toThrow(kind);

    expect(mocks.issueGatewayToken).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});

describe("登录 IPC 设备失败显式返回", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveSession.mockResolvedValue(true);
  });

  it("登录期设备登记失败返回结构化错误码，供登录页文案与重试消费", async () => {
    mocks.request.mockResolvedValue(new Response(JSON.stringify({
      account_id: "account-a",
      email: "a@example.com",
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 900,
    }), { status: 200 }));
    mocks.ensureDeviceRegistered.mockRejectedValue(Object.assign(
      new Error("DEVICE_REGISTRATION_FAILED: 设备身份登记失败"),
      { code: "DEVICE_REGISTRATION_FAILED", detail: "设备身份登记失败", status: 502 },
    ));
    registerAuthIpc();

    const result = await mocks.handlers.get("auth:login")?.(
      {}, { email: "a@example.com", password: "password" },
    ) as { status: number; body: Record<string, unknown> };

    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      code: "DEVICE_REGISTRATION_FAILED", message: "设备身份登记失败",
    });
    expect(mocks.saveSession).not.toHaveBeenCalled();
  });
});

describe("恢复路径设备登记统一", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.ensureDeviceRegistered.mockResolvedValue({
      device_id: "device-restored", public_key_fingerprint: "fp",
    });
  });

  it("恢复路径与登录路径共用 ensureDeviceRegistered，并把登记设备号带入网关令牌与运行时", async () => {
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "account-a", email: "a@example.com", refresh_token: "refresh",
    });
    vi.mocked(restoreAccount).mockImplementationOnce(async (_session, deps) => {
      await deps.establishRuntime({
        account_id: "account-a",
        email: "a@example.com",
        access_token: "access-restored",
        expires_at: Date.now() + 60_000,
      });
      return {
        account: { account_id: "account-a", email: "a@example.com" },
        restore_status: "restored",
      };
    });
    registerAuthIpc();

    const result = await mocks.handlers.get("auth:restore")?.();

    expect(mocks.ensureDeviceRegistered).toHaveBeenCalledWith(
      expect.anything(), "account-a", "access-restored",
    );
    expect(mocks.issueGatewayToken).toHaveBeenCalledWith(
      "account-a", expect.any(String), "access-restored", "device-restored",
      expect.any(Function), expect.any(Function),
    );
    expect(result).toMatchObject({ restore_status: "restored" });
  });

  it("只读生命周期监听在重置与账号建立时通知活跃账号变化", async () => {
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "account-a", email: "a@example.com", refresh_token: "refresh",
    });
    vi.mocked(restoreAccount).mockImplementationOnce(async (_session, deps) => {
      await deps.establishRuntime({
        account_id: "account-a",
        email: "a@example.com",
        access_token: "access-restored",
        expires_at: Date.now() + 60_000,
      });
      return {
        account: { account_id: "account-a", email: "a@example.com" },
        restore_status: "restored",
      };
    });
    const seen: Array<string | null> = [];
    const off = onActiveAccountChange(() => {
      seen.push(activeAccountId());
    });
    try {
      registerAuthIpc();
      const result = await mocks.handlers.get("auth:restore")?.();
      expect(result).toMatchObject({ restore_status: "restored" });
      expect(seen[0]).toBeNull();
      expect(seen.at(-1)).toBe("account-a");
    } finally {
      off();
    }
  });
});

describe("凭证轮换单一事务", () => {
  const BASE_TIME = Date.parse("2026-12-06T08:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // 建立活跃账号后把时钟推过 access 有效期：currentBearerToken 走刷新路径
  async function establishWithExpiredAccess(): Promise<void> {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-1", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "acct-1",
      email: "a@b.c",
      refresh_token: "r1",
    });
    mocks.pushAuthState.mockClear();
    vi.setSystemTime(BASE_TIME + 901_000);
  }

  it("刷新成功后同步内核令牌（轮换单一事务）", async () => {
    await establishWithExpiredAccess();
    vi.mocked(refreshPersistedSession).mockResolvedValueOnce({
      kind: "refreshed",
      access_token: "new-token",
      refresh_token: "r2",
      expires_at: BASE_TIME + 901_000 + 900_000,
      session_persistence: "encrypted",
    });

    expect(await currentBearerToken()).toBe("new-token");
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "new-token" });
  });

  it("到期前主动续期并推送内核（主进程空闲时内核令牌不过期）", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-pro", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "acct-pro", email: "a@b.c", refresh_token: "r1",
    });
    vi.mocked(refreshPersistedSession).mockResolvedValueOnce({
      kind: "refreshed",
      access_token: "pro-new",
      refresh_token: "r2",
      expires_at: BASE_TIME + 900_000 + 900_000,
      session_persistence: "encrypted",
    });
    // 到期前 1 分钟（840s）主动刷新，无需任何按需取令牌调用
    await vi.advanceTimersByTimeAsync(840_000);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "pro-new" });
  });

  it("后台持久化失败（memory_only）保留已轮换 refresh_token 继续续期，不重放旧令牌", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-mem", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.mocked(loadSession).mockResolvedValue({
      account_id: "acct-mem", email: "a@b.c", refresh_token: "r1",
    });
    const refreshTokens: string[] = [];
    vi.mocked(refreshPersistedSession).mockImplementation(async (session) => {
      refreshTokens.push(session.refresh_token);
      if (refreshTokens.length === 1) {
        return {
          kind: "refreshed",
          access_token: "mem-a1",
          refresh_token: "r2",
          expires_at: BASE_TIME + 1_740_000,
          session_persistence: "memory_only",
        };
      }
      return {
        kind: "refreshed",
        access_token: "mem-a2",
        refresh_token: "r3",
        expires_at: BASE_TIME + 2_640_000,
        session_persistence: "encrypted",
      };
    });
    await vi.advanceTimersByTimeAsync(840_000);
    expect(refreshTokens).toEqual(["r1"]);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "mem-a1" });
    await vi.advanceTimersByTimeAsync(840_000);
    expect(refreshTokens).toEqual(["r1", "r2"]);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "mem-a2" });
  });

  it("后台续期异常显式告警并退避重试，不产生未处理拒绝", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-err", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.mocked(loadSession).mockResolvedValue({
      account_id: "acct-err", email: "a@b.c", refresh_token: "r1",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      vi.mocked(refreshPersistedSession)
        .mockRejectedValueOnce(new Error("background refresh failed"))
        .mockResolvedValueOnce({
          kind: "refreshed",
          access_token: "err-new",
          refresh_token: "r2",
          expires_at: BASE_TIME + 1_740_000,
          session_persistence: "encrypted",
        });
      await vi.advanceTimersByTimeAsync(840_000);
      await new Promise<void>((resolve) => process.nextTick(resolve));
      expect(unhandled).toEqual([]);
      expect(warn).toHaveBeenCalled();
      expect(mocks.pushAuthState).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "err-new" });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("刷新推送在途期间新登录：旧完成不得覆盖新账号主动续期定时器", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra1", access_token: "a-old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "acct-a", email: "a@b.c", refresh_token: "ra1",
    });
    let releasePush!: () => void;
    const pendingPush = new Promise<void>((resolve) => { releasePush = resolve; });
    mocks.pushAuthState.mockImplementationOnce(() => pendingPush);
    vi.mocked(refreshPersistedSession).mockResolvedValueOnce({
      kind: "refreshed",
      access_token: "a-new",
      refresh_token: "ra2",
      expires_at: BASE_TIME + 1_740_000,
      session_persistence: "encrypted",
    });
    await vi.advanceTimersByTimeAsync(840_000);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "a-new" });
    mocks.pushAuthState.mockResolvedValue(undefined);
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "acct-b", email: "b@b.c", refresh_token: "rb1",
    });
    vi.mocked(refreshPersistedSession).mockResolvedValueOnce({
      kind: "refreshed",
      access_token: "b-new",
      refresh_token: "rb2",
      expires_at: BASE_TIME + 1_980_000,
      session_persistence: "encrypted",
    });
    await establishSession(
      { account_id: "acct-b", refresh_token: "rb1", access_token: "b-old", expires_in: 300 },
      "b@b.c",
    );
    releasePush();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(240_000);
    const bCalls = vi.mocked(refreshPersistedSession).mock.calls
      .filter(([session]) => session.account_id === "acct-b");
    expect(bCalls).toHaveLength(1);
    expect(bCalls[0][0].refresh_token).toBe("rb1");
    expect(mocks.pushAuthState).toHaveBeenLastCalledWith({ loginToken: "b-new" });
  });

  it("内核推送失败不阻断刷新，下次取令牌补推", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await establishWithExpiredAccess();
    vi.mocked(refreshPersistedSession).mockResolvedValueOnce({
      kind: "refreshed",
      access_token: "new-token",
      refresh_token: "r2",
      expires_at: BASE_TIME + 901_000 + 900_000,
      session_persistence: "encrypted",
    });
    mocks.pushAuthState.mockRejectedValueOnce(new Error("内核未启动"));

    expect(await currentBearerToken()).toBe("new-token");
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "new-token" });

    // access 仍有效：再次取令牌时把待补推令牌收敛到内核
    expect(await currentBearerToken()).toBe("new-token");
    expect(mocks.pushAuthState).toHaveBeenLastCalledWith({ loginToken: "new-token" });
    expect(mocks.pushAuthState).toHaveBeenCalledTimes(2);
  });
});

describe("会话所有权与持久事务收口", () => {
  const BASE_TIME = Date.parse("2026-12-06T08:00:00Z");

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.mocked(loadSession).mockReset();
    vi.mocked(refreshPersistedSession).mockReset();
    vi.mocked(restoreAccount).mockReset();
  });

  it("并发续期单飞覆盖读盘：第二请求延迟读盘不重放旧 refresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BASE_TIME);
    await establishSession(
      { account_id: "acct-sf", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    vi.setSystemTime(BASE_TIME + 901_000);
    mocks.pushAuthState.mockClear();
    let releaseLoad!: (value: { account_id: string; email: string; refresh_token: string }) => void;
    const delayedLoad = new Promise<{ account_id: string; email: string; refresh_token: string }>(
      (resolve) => { releaseLoad = resolve; },
    );
    vi.mocked(loadSession)
      .mockResolvedValueOnce({ account_id: "acct-sf", email: "a@b.c", refresh_token: "r1" })
      .mockImplementationOnce(() => delayedLoad);
    const refreshTokens: string[] = [];
    vi.mocked(refreshPersistedSession).mockImplementation(async (session) => {
      refreshTokens.push(session.refresh_token);
      return {
        kind: "refreshed",
        access_token: `new-${refreshTokens.length}`,
        refresh_token: "r2",
        expires_at: BASE_TIME + 1_901_000,
        session_persistence: "encrypted",
      };
    });
    const first = currentBearerToken();
    const second = currentBearerToken();
    await vi.advanceTimersByTimeAsync(0);
    const firstResult = await first;
    releaseLoad({ account_id: "acct-sf", email: "a@b.c", refresh_token: "r1" });
    const secondResult = await second;
    expect(refreshTokens).toEqual(["r1"]);
    expect(firstResult).toBe("new-1");
    expect(secondResult).toBe("new-1");
  });

  it("A 刷新保存挂起期间登录 B：旧 A 完成不得覆盖 B 的凭据/内核/定时器", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    let saveCall = 0;
    let releaseASave!: (value: boolean) => void;
    const aSave = new Promise<boolean>((resolve) => { releaseASave = resolve; });
    mocks.saveSession.mockImplementation(() => {
      saveCall += 1;
      if (saveCall === 1) return Promise.resolve(true);
      if (saveCall === 2) return aSave;
      return Promise.resolve(true);
    });
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra1", access_token: "a-old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.setSystemTime(BASE_TIME + 901_000);
    vi.mocked(loadSession).mockResolvedValueOnce({
      account_id: "acct-a", email: "a@b.c", refresh_token: "ra1",
    });
    const refreshedAccounts: string[] = [];
    vi.mocked(refreshPersistedSession).mockImplementation(async (session, deps) => {
      refreshedAccounts.push(session.account_id);
      if (session.account_id === "acct-a") {
        const saved = await deps.saveSession({
          account_id: "acct-a", email: "a@b.c", refresh_token: "ra2",
        });
        return {
          kind: "refreshed",
          access_token: "a-new",
          refresh_token: "ra2",
          expires_at: BASE_TIME + 2_600_000,
          session_persistence: saved ? "encrypted" : "memory_only",
        };
      }
      return {
        kind: "refreshed",
        access_token: "b-new",
        refresh_token: "rb2",
        expires_at: BASE_TIME + 2_100_000,
        session_persistence: "encrypted",
      };
    });
    const aPending = currentBearerToken();
    for (let i = 0; i < 20 && saveCall < 2; i += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(saveCall).toBe(2);
    await establishSession(
      { account_id: "acct-b", refresh_token: "rb1", access_token: "b-old", expires_in: 300 },
      "b@b.c",
    );
    expect(await currentBearerToken()).toBe("b-old");
    releaseASave(true);
    await expect(aPending).resolves.toBeNull();
    expect(await currentBearerToken()).toBe("b-old");
    const loginTokens = mocks.pushAuthState.mock.calls.map(
      ([arg]) => (arg as { loginToken?: string }).loginToken,
    );
    expect(loginTokens).not.toContain("a-new");
    expect(loginTokens.at(-1)).toBe("b-old");
    const savedSessions = mocks.saveSession.mock.calls.map(
      ([saved]) => saved as { account_id: string },
    );
    expect(savedSessions.at(-1)?.account_id).toBe("acct-b");
    await vi.advanceTimersByTimeAsync(240_000);
    expect(refreshedAccounts).toContain("acct-b");
    expect(mocks.pushAuthState).toHaveBeenLastCalledWith({ loginToken: "b-new" });
  });

  it("memory_only 登录保留真实 refresh，可连续两次主动续期", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    mocks.saveSession.mockResolvedValue(false);
    await establishSession(
      { account_id: "acct-mem-login", refresh_token: "r1", access_token: "old", expires_in: 900 },
      "a@b.c",
    );
    mocks.pushAuthState.mockClear();
    vi.mocked(loadSession).mockResolvedValue(null);
    const tokens: string[] = [];
    vi.mocked(refreshPersistedSession).mockImplementation(async (session) => {
      tokens.push(session.refresh_token);
      if (tokens.length === 1) {
        return {
          kind: "refreshed",
          access_token: "m1",
          refresh_token: "r2",
          expires_at: BASE_TIME + 1_740_000,
          session_persistence: "memory_only",
        };
      }
      return {
        kind: "refreshed",
        access_token: "m2",
        refresh_token: "r3",
        expires_at: BASE_TIME + 2_640_000,
        session_persistence: "memory_only",
      };
    });
    await vi.advanceTimersByTimeAsync(840_000);
    expect(tokens).toEqual(["r1"]);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "m1" });
    await vi.advanceTimersByTimeAsync(840_000);
    expect(tokens).toEqual(["r1", "r2"]);
    expect(mocks.pushAuthState).toHaveBeenCalledWith({ loginToken: "m2" });
  });

  it("恢复刷新已轮换但运行时失败：重试使用内存 r2 而非旧盘 r1", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(BASE_TIME);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    registerAuthIpc();
    await mocks.handlers.get("auth:logout")!({});
    vi.unstubAllGlobals();
    vi.mocked(loadSession).mockReset();
    vi.mocked(loadSession).mockResolvedValue({
      account_id: "acct-restore", email: "r@b.c", refresh_token: "r1",
    });
    const seen: string[] = [];
    vi.mocked(restoreAccount)
      .mockImplementationOnce(async (session, deps) => {
        seen.push(session.refresh_token);
        deps.rememberSession?.({
          account_id: "acct-restore", email: "r@b.c", refresh_token: "r2",
        });
        return {
          account: null, restore_status: "unavailable",
          detail: "账号运行时恢复失败，持久会话已保留",
        };
      })
      .mockImplementationOnce(async (session, deps) => {
        seen.push(session.refresh_token);
        await deps.establishRuntime({
          account_id: "acct-restore", email: "r@b.c",
          access_token: "access-r", expires_at: Date.now() + 600_000,
        });
        return {
          account: { account_id: "acct-restore", email: "r@b.c" },
          restore_status: "restored",
        };
      });
    registerAuthIpc();
    const first = await mocks.handlers.get("auth:restore")?.();
    expect(first).toMatchObject({ restore_status: "unavailable" });
    const second = await mocks.handlers.get("auth:restore")?.();
    expect(second).toMatchObject({ restore_status: "restored" });
    expect(seen).toEqual(["r1", "r2"]);
  });
});

describe("退出登录所有权作用域", () => {
  const BASE_TIME = Date.parse("2026-12-06T08:00:00Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    vi.clearAllMocks();
    mocks.saveSession.mockReset();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockReset();
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockReset();
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockReset();
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.ensureDeviceRegistered.mockReset();
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
    vi.mocked(loadSession).mockReset();
    vi.mocked(clearSession).mockReset();
    vi.mocked(loadSession).mockResolvedValue(null);
    vi.mocked(clearSession).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function flushUntil(check: () => boolean): Promise<void> {
    for (let i = 0; i < 60 && !check(); i += 1) await Promise.resolve();
  }

  it("owner 为空 restore/旧 logout 读盘挂起：B 登录后旧 logout 不清 B、不返回 logged_out:true", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    registerAuthIpc();
    // 清理上一个用例可能遗留的会话，构造 owner 为空基线
    await mocks.handlers.get("auth:logout")!({});
    vi.mocked(clearSession).mockClear();
    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();
    fetchMock.mockClear();
    let releaseRestore!: (value: null) => void;
    let releaseLogout!: (value: null) => void;
    const restoreLoad = new Promise<null>((resolve) => { releaseRestore = resolve; });
    const logoutLoad = new Promise<null>((resolve) => { releaseLogout = resolve; });
    vi.mocked(loadSession).mockReset();
    vi.mocked(loadSession)
      .mockImplementationOnce(() => restoreLoad)
      .mockImplementationOnce(() => logoutLoad);

    const restorePending = mocks.handlers.get("auth:restore")!({});
    await Promise.resolve();
    const logoutPending = mocks.handlers.get("auth:logout")!({});
    await Promise.resolve();
    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();
    await establishSession(
      { account_id: "acct-b", refresh_token: "rb", access_token: "b-access", expires_in: 900 },
      "b@b.c",
    );
    const startsAfterB = mocks.start.mock.calls.length;
    const pushesAfterB = mocks.pushAuthState.mock.calls.length;
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");

    releaseLogout(null);
    const logoutResult = await logoutPending as {
      logged_out: boolean; remote_confirmed: boolean;
    };
    expect(logoutResult).toEqual({ logged_out: false, remote_confirmed: false });
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");
    expect(vi.mocked(clearSession)).not.toHaveBeenCalled();
    expect(mocks.start.mock.calls.length).toBe(startsAfterB);
    expect(mocks.pushAuthState.mock.calls.length).toBe(pushesAfterB);
    expect(fetchMock).not.toHaveBeenCalled();

    releaseRestore(null);
    await restorePending;
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");
  });

  it("A logout clear 挂起期间登录 B：释放后不清 B、不重启 B", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra", access_token: "a-access", expires_in: 900 },
      "a@a.c",
    );
    registerAuthIpc();
    let releaseClear!: () => void;
    let clearStarted = false;
    const clearPending = new Promise<void>((resolve) => { releaseClear = resolve; });
    vi.mocked(clearSession).mockReset();
    vi.mocked(clearSession).mockImplementationOnce(() => {
      clearStarted = true;
      return clearPending;
    });
    const logoutPending = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => clearStarted);
    expect(clearStarted).toBe(true);

    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();
    await establishSession(
      { account_id: "acct-b", refresh_token: "rb", access_token: "b-access", expires_in: 900 },
      "b@b.c",
    );
    const startsAfterB = mocks.start.mock.calls.length;
    const pushesAfterB = mocks.pushAuthState.mock.calls.length;
    releaseClear();
    const result = await logoutPending as {
      logged_out: boolean; remote_confirmed: boolean;
    };
    expect(result).toEqual({ logged_out: false, remote_confirmed: false });
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");
    expect(mocks.start.mock.calls.length).toBe(startsAfterB);
    expect(mocks.pushAuthState.mock.calls.length).toBe(pushesAfterB);
  });

  it("A 本地已清但 remote 挂起期间登录 B：迟到 A 返回不置 logged_out:true", async () => {
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra", access_token: "a-access", expires_in: 900 },
      "a@a.c",
    );
    registerAuthIpc();
    let releaseRevoke!: (response: Response) => void;
    let revokeStarted = false;
    const revokePending = new Promise<Response>((resolve) => { releaseRevoke = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/v1/auth/logout")) {
        revokeStarted = true;
        return revokePending;
      }
      return Promise.resolve(new Response("{}", { status: 401 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const logoutPending = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => revokeStarted);
    expect(revokeStarted).toBe(true);

    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();
    await establishSession(
      { account_id: "acct-b", refresh_token: "rb", access_token: "b-access", expires_in: 900 },
      "b@b.c",
    );
    const startsAfterB = mocks.start.mock.calls.length;
    const pushesAfterB = mocks.pushAuthState.mock.calls.length;
    releaseRevoke(new Response("{}", { status: 200 }));
    const result = await logoutPending as {
      logged_out: boolean; remote_confirmed: boolean;
    };
    expect(result).toEqual({ logged_out: false, remote_confirmed: false });
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");
    expect(mocks.start.mock.calls.length).toBe(startsAfterB);
    expect(mocks.pushAuthState.mock.calls.length).toBe(pushesAfterB);
  });

  it("本地 clear 失败保留当前会话与可重试退出，不触发重启或 logged_out", async () => {
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra", access_token: "a-access", expires_in: 900 },
      "a@a.c",
    );
    registerAuthIpc();
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(clearSession).mockReset();
    vi.mocked(clearSession)
      .mockRejectedValueOnce(new Error("disk denied"))
      .mockResolvedValue(undefined);
    mocks.start.mockClear();
    await expect(mocks.handlers.get("auth:logout")!({})).rejects.toThrow("disk denied");
    expect(activeAccountId()).toBe("acct-a");
    expect(await currentBearerToken()).toBe("a-access");
    expect(mocks.start.mock.calls.some(([account]) => account === null)).toBe(false);

    const retry = await mocks.handlers.get("auth:logout")!({}) as {
      logged_out: boolean; remote_confirmed: boolean;
    };
    expect(retry).toEqual({ logged_out: true, remote_confirmed: true });
    expect(activeAccountId()).toBeNull();
    expect(await currentBearerToken()).toBeNull();
    expect(mocks.start.mock.calls.some(([account]) => account === null)).toBe(true);
  });

  it("B 新退出不共享 A 旧 flight，同会话重复退出共享且旧 finally 不清新 flight", async () => {
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra", access_token: "a-access", expires_in: 900 },
      "a@a.c",
    );
    registerAuthIpc();
    let releaseARevoke!: (response: Response) => void;
    let releaseBRevoke!: (response: Response) => void;
    let aRevokeStarted = false;
    let bRevokeStarted = false;
    let logoutFetches = 0;
    const aRevoke = new Promise<Response>((resolve) => { releaseARevoke = resolve; });
    const bRevoke = new Promise<Response>((resolve) => { releaseBRevoke = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/v1/auth/logout")) {
        logoutFetches += 1;
        if (!aRevokeStarted) {
          aRevokeStarted = true;
          return aRevoke;
        }
        if (!bRevokeStarted) {
          bRevokeStarted = true;
          return bRevoke;
        }
        return Promise.resolve(new Response("{}", { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 401 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const logoutA1 = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => aRevokeStarted);
    expect(aRevokeStarted).toBe(true);
    const logoutA2 = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => false);
    expect(logoutFetches).toBe(1);

    await establishSession(
      { account_id: "acct-b", refresh_token: "rb", access_token: "b-access", expires_in: 900 },
      "b@b.c",
    );
    const logoutB1 = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => bRevokeStarted);
    expect(bRevokeStarted).toBe(true);

    releaseARevoke(new Response("{}", { status: 200 }));
    const resultA1 = await logoutA1 as { logged_out: boolean; remote_confirmed: boolean };
    const resultA2 = await logoutA2 as { logged_out: boolean; remote_confirmed: boolean };
    expect(resultA1).toEqual({ logged_out: false, remote_confirmed: false });
    expect(resultA2).toEqual({ logged_out: false, remote_confirmed: false });

    const logoutB2 = mocks.handlers.get("auth:logout")!({});
    await flushUntil(() => false);
    expect(logoutFetches).toBe(2);
    releaseBRevoke(new Response("{}", { status: 200 }));
    const resultB1 = await logoutB1 as { logged_out: boolean; remote_confirmed: boolean };
    const resultB2 = await logoutB2 as { logged_out: boolean; remote_confirmed: boolean };
    expect(resultB1).toEqual({ logged_out: true, remote_confirmed: true });
    expect(resultB2).toEqual({ logged_out: true, remote_confirmed: true });
    expect(activeAccountId()).toBeNull();
    expect(await currentBearerToken()).toBeNull();
  });
});

describe("恢复与退出所有权屏障", () => {
  const BASE_TIME = Date.parse("2026-12-06T08:00:00Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    vi.clearAllMocks();
    mocks.saveSession.mockReset();
    mocks.saveSession.mockResolvedValue(true);
    mocks.issueGatewayToken.mockReset();
    mocks.issueGatewayToken.mockResolvedValue({ id: "token-a", token: "secret" });
    mocks.start.mockReset();
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockReset();
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.ensureDeviceRegistered.mockReset();
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
    vi.mocked(loadSession).mockReset();
    vi.mocked(clearSession).mockReset();
    vi.mocked(loadSession).mockResolvedValue(null);
    vi.mocked(clearSession).mockResolvedValue(undefined);
    vi.mocked(restoreAccount).mockReset();
    vi.mocked(refreshPersistedSession).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function flushUntil(check: () => boolean): Promise<void> {
    for (let i = 0; i < 60 && !check(); i += 1) await Promise.resolve();
  }

  it("退出清盘挂起期间恢复被屏障拒绝：不读旧会话、不重启恢复，退出仍完成", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await establishSession(
      { account_id: "acct-exit", refresh_token: "re", access_token: "e-access", expires_in: 900 },
      "e@e.c",
    );
    registerAuthIpc();
    let clearStarted = false;
    let releaseClear!: () => void;
    const clearPending = new Promise<void>((resolve) => { releaseClear = resolve; });
    vi.mocked(clearSession).mockReset();
    vi.mocked(clearSession).mockImplementationOnce(() => {
      clearStarted = true;
      return clearPending;
    });
    const restoreAccountMock = vi.mocked(restoreAccount).mockResolvedValue({
      account: { account_id: "acct-exit", email: "e@e.c" },
      restore_status: "restored",
    });
    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();

    const logoutPending = mocks.handlers.get("auth:logout")!({}) as Promise<{
      logged_out: boolean; remote_confirmed: boolean;
    }>;
    await flushUntil(() => clearStarted);
    expect(clearStarted).toBe(true);

    const restoreResult = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restoreResult).toMatchObject({ account: null });
    expect(restoreResult.restore_status).not.toBe("restored");
    expect(loadSession).not.toHaveBeenCalled();
    expect(restoreAccountMock).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(activeAccountId()).toBe("acct-exit");

    releaseClear();
    await expect(logoutPending).resolves.toEqual({ logged_out: true, remote_confirmed: true });
    expect(activeAccountId()).toBeNull();
    expect(await currentBearerToken()).toBeNull();
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("退出本地已清、远端等待期间恢复返回登出且不夺走退出所有权", async () => {
    await establishSession(
      { account_id: "acct-remote", refresh_token: "rr", access_token: "r-access", expires_in: 900 },
      "r@r.c",
    );
    registerAuthIpc();
    let revokeStarted = false;
    let releaseRevoke!: (response: Response) => void;
    const revokePending = new Promise<Response>((resolve) => { releaseRevoke = resolve; });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/v1/auth/logout")) {
        revokeStarted = true;
        return revokePending;
      }
      return Promise.resolve(new Response("{}", { status: 401 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const restoreAccountMock = vi.mocked(restoreAccount).mockResolvedValue({
      account: { account_id: "acct-remote", email: "r@r.c" },
      restore_status: "restored",
    });

    const logoutPending = mocks.handlers.get("auth:logout")!({}) as Promise<{
      logged_out: boolean; remote_confirmed: boolean;
    }>;
    await flushUntil(() => revokeStarted);
    expect(revokeStarted).toBe(true);
    expect(activeAccountId()).toBeNull();
    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();

    const restoreResult = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restoreResult).toEqual({ account: null, restore_status: "logged_out" });
    expect(loadSession).not.toHaveBeenCalled();
    expect(restoreAccountMock).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.pushAuthState).not.toHaveBeenCalled();

    releaseRevoke(new Response("{}", { status: 200 }));
    await expect(logoutPending).resolves.toEqual({ logged_out: true, remote_confirmed: true });
    expect(activeAccountId()).toBeNull();
  });

  it("退出挂起时显式登录 B 顶替旧退出，后续恢复只认 B 且旧退出不清 B", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await establishSession(
      { account_id: "acct-a", refresh_token: "ra", access_token: "a-access", expires_in: 900 },
      "a@a.c",
    );
    registerAuthIpc();
    let clearStarted = false;
    let releaseClear!: () => void;
    const clearPending = new Promise<void>((resolve) => { releaseClear = resolve; });
    vi.mocked(clearSession).mockReset();
    vi.mocked(clearSession).mockImplementationOnce(() => {
      clearStarted = true;
      return clearPending;
    });
    const restoreAccountMock = vi.mocked(restoreAccount).mockImplementationOnce(async (session, deps) => {
      await deps.establishRuntime({
        account_id: session.account_id,
        email: session.email,
        access_token: `access-${session.refresh_token}`,
        expires_at: Date.now() + 600_000,
      });
      return {
        account: { account_id: session.account_id, email: session.email },
        restore_status: "restored",
      };
    });

    const logoutPending = mocks.handlers.get("auth:logout")!({}) as Promise<{
      logged_out: boolean; remote_confirmed: boolean;
    }>;
    await flushUntil(() => clearStarted);
    const barrier = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(barrier).toMatchObject({ account: null });
    expect(barrier.restore_status).not.toBe("restored");
    expect(restoreAccountMock).not.toHaveBeenCalled();

    await establishSession(
      { account_id: "acct-b", refresh_token: "rb", access_token: "b-access", expires_in: 900 },
      "b@b.c",
    );
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("b-access");

    const restoreAfterLogin = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restoreAfterLogin).toMatchObject({
      account: { account_id: "acct-b", email: "b@b.c" },
      restore_status: "restored",
    });
    expect(restoreAccountMock).toHaveBeenCalledTimes(1);
    expect(restoreAccountMock.mock.calls[0][0]).toMatchObject({
      account_id: "acct-b", refresh_token: "rb",
    });
    expect(await currentBearerToken()).toBe("access-rb");

    releaseClear();
    await expect(logoutPending).resolves.toEqual({ logged_out: false, remote_confirmed: false });
    expect(activeAccountId()).toBe("acct-b");
    expect(await currentBearerToken()).toBe("access-rb");
    expect(clearSession).toHaveBeenCalledTimes(1);
  });

  it("旧恢复挂起期间显式登录 B：旧恢复返回失效且不清盘、不覆盖 B 的内存与持久凭据", async () => {
    await establishSession(
      { account_id: "acct-old", refresh_token: "ro", access_token: "old-access", expires_in: 900 },
      "o@o.c",
    );
    registerAuthIpc();
    let restoreStarted = false;
    let releaseRestore!: () => void;
    const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    const restoreAccountMock = vi.mocked(restoreAccount).mockImplementationOnce(async (_session, deps) => {
      restoreStarted = true;
      await restoreGate;
      await deps.clearSession();
      deps.rememberSession?.({
        account_id: "acct-old", email: "o@o.c", refresh_token: "ro-late",
      });
      return {
        account: { account_id: "acct-old", email: "o@o.c" },
        restore_status: "restored",
      };
    });
    const restorePending = mocks.handlers.get("auth:restore")!({}) as Promise<RestoreResult>;
    await flushUntil(() => restoreStarted);
    expect(restoreStarted).toBe(true);

    await establishSession(
      { account_id: "acct-new", refresh_token: "rn", access_token: "new-access", expires_in: 900 },
      "n@n.c",
    );
    mocks.start.mockClear();
    mocks.pushAuthState.mockClear();
    vi.mocked(clearSession).mockClear();
    releaseRestore();
    const restoreResult = await restorePending;

    expect(restoreResult).toMatchObject({
      account: null,
      restore_status: "unavailable",
      detail: "会话已切换，旧恢复结果已忽略",
    });
    expect(restoreAccountMock).toHaveBeenCalledTimes(1);
    expect(clearSession).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(activeAccountId()).toBe("acct-new");
    expect(await currentBearerToken()).toBe("new-access");
  });
});
