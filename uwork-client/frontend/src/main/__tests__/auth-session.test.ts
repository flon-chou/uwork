import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { establishSession } from "../auth";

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
