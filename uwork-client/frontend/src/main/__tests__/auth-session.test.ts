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

import { currentBearerToken, establishSession, registerAuthIpc } from "../auth";
import { loadSession } from "../auth-session-store";
import { refreshPersistedSession, restoreAccount } from "../auth-restore";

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
