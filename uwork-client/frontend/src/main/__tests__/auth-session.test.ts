import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ensureDeviceRegistered: vi.fn(),
  issueGatewayToken: vi.fn(),
  saveSession: vi.fn(),
  start: vi.fn(),
  pushAuthState: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-test" },
  safeStorage: {},
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../device", () => ({ ensureDeviceRegistered: mocks.ensureDeviceRegistered }));
vi.mock("../kernel", () => ({
  KernelSupervisor: class {
    account = null;
    start = mocks.start;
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

import { currentBearerToken, establishSession } from "../auth";
import { loadSession } from "../auth-session-store";
import { refreshPersistedSession } from "../auth-restore";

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
