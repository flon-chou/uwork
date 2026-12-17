// CRED3 B1：内核票据签发强校——切号窗口内拒签（零跨账号写入），禁空账号回退。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  account: null as string | null,
  start: vi.fn<(accountId: string | null) => Promise<number>>(),
  request: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  ticket: vi.fn<(accountId: string, ttl?: number) => string>(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-ticket", isPackaged: false },
  safeStorage: {},
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../kernel", () => ({
  KernelSupervisor: class {
    onReady: ((accountId: string | null) => Promise<void>) | null = null;
    get account(): string | null {
      return mocks.account;
    }
    start = mocks.start;
    request = mocks.request;
    ticket = mocks.ticket;
    pushAuthState = vi.fn();
  },
}));
vi.mock("../device", () => ({ ensureDeviceRegistered: vi.fn() }));
vi.mock("../auth-session-store", () => ({
  clearSession: vi.fn(),
  invalidateSessionWrites: vi.fn(),
  loadSession: vi.fn(async () => null),
  saveSession: vi.fn(),
}));
vi.mock("../gateway-token", () => ({
  decryptGatewayToken: vi.fn(async () => null),
  encryptGatewayToken: vi.fn(async () => {}),
  issueGatewayToken: vi.fn(),
  revokeGatewayToken: vi.fn(),
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn() }));
vi.mock("../settings", () => ({
  loadDeviceSettings: vi.fn(() => ({ settings: {} })),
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

async function loadTicketJson() {
  vi.resetModules();
  const module = await import("../auth");
  return module.kernelTicketJson;
}

describe("内核票据签发强校（CRED3 B1）", () => {
  beforeEach(() => {
    mocks.account = null;
    mocks.start.mockReset();
    mocks.request.mockReset();
    mocks.ticket.mockReset();
    mocks.ticket.mockImplementation((accountId: string) => `ticket:${accountId}`);
    mocks.request.mockResolvedValue({
      status: 200,
      text: async () => '{"ok":true}',
    } as unknown as Response);
  });

  it("载荷账号与内核运行时一致：按 expected 签票并放行", async () => {
    mocks.account = "acct-a";
    const kernelTicketJson = await loadTicketJson();

    const result = await kernelTicketJson(
      "/v1/connector-secrets", { secrets: {} }, {}, "acct-a");

    expect(result.status).toBe(200);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const init = mocks.request.mock.calls[0][1];
    expect((init?.headers as Record<string, string>)["x-uwork-kernel-ticket"])
      .toBe("ticket:acct-a");
  });

  it("ensureKernel 期间切号：拒签且零请求（零跨账号写入）", async () => {
    // 引导内核启动期间账号被切到 acct-b（模拟并发登录/退出把运行时换走）
    mocks.start.mockImplementation(async () => {
      mocks.account = "acct-b";
      return 19000;
    });
    const kernelTicketJson = await loadTicketJson();

    const result = await kernelTicketJson(
      "/v1/connector-secrets", { secrets: { "uwork:connector:x:K": "v" } }, {}, "acct-a");

    expect(result.status).toBe(409);
    expect(String(result.body.detail)).toContain("内核运行时账号已切换");
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.ticket).not.toHaveBeenCalled();
  });

  it("无账号主体时拒绝签票，不回退空账号", async () => {
    mocks.start.mockImplementation(async () => 19000);  // 启动后仍是引导运行时
    const kernelTicketJson = await loadTicketJson();

    const result = await kernelTicketJson("/v1/connector-secrets");

    expect(result.status).toBe(401);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.ticket).not.toHaveBeenCalled();
  });

  it("未传 expected 的旧调用面仍以内核运行时账号签票（不落空主体）", async () => {
    mocks.account = "acct-a";
    const kernelTicketJson = await loadTicketJson();

    const result = await kernelTicketJson("/v1/capabilities");

    expect(result.status).toBe(200);
    expect(mocks.ticket).toHaveBeenCalledWith("acct-a");
  });
});