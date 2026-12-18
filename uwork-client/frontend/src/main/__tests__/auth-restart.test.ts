// FINAL M1：退出重启屏障回归——普通 IPC 必须等待 runtimeRestart 完成（不打旧端口）；
// 仅账号运行时启动中的 onReady 调用链显式豁免（start 等 onReady、onReady 等重启的互锁）。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  account: null as string | null,
  port: null as number | null,
  start: vi.fn<(accountId: string | null) => Promise<number>>(),
  request: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  requestPorts: [] as Array<number | null>,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  readyChainForStart: null as ((accountId: string) => Promise<void>) | null,
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-restart", isPackaged: false },
  safeStorage: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
    on: vi.fn(),
  },
}));
vi.mock("../kernel", () => ({
  KernelSupervisor: class {
    onReady: ((accountId: string | null) => Promise<void>) | null = null;
    get account(): string | null {
      return mocks.account;
    }
    start = mocks.start;
    request = mocks.request;
    ticket = (accountId: string) => `ticket:${accountId}`;
    pushAuthState = vi.fn(async () => {});
  },
}));
vi.mock("../device", () => ({
  ensureDeviceRegistered: vi.fn(async () => ({ device_id: "dev-a" })),
}));
vi.mock("../auth-session-store", () => ({
  clearSession: vi.fn(async () => {}),
  invalidateSessionWrites: vi.fn(),
  loadSession: vi.fn(async () => null),
  saveSession: vi.fn(async () => true),
}));
vi.mock("../gateway-token", () => ({
  decryptGatewayToken: vi.fn(async () => null),
  encryptGatewayToken: vi.fn(async () => {}),
  issueGatewayToken: vi.fn(async () => ({ id: "gw-1", token: "gateway-token" })),
  revokeGatewayToken: vi.fn(),
}));
vi.mock("../gateway-credential", () => ({
  ensureGatewayCredential: vi.fn(async () => "cred-a"),
}));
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
vi.mock("../logout-flow", () => ({
  performLogout: vi.fn(async (deps: {
    clearLocalState: (accountId: string | null) => void;
    restartRuntime: () => void;
  }) => {
    deps.clearLocalState("acct-a");
    deps.restartRuntime();
    return { logged_out: true, remote_confirmed: false };
  }),
}));

function tick(ms = 20): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function deferred(): {promise: Promise<void>; resolve: () => void} {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

async function importAuth(): Promise<typeof import("../auth")> {
  vi.resetModules();
  return await import("../auth");
}

describe("ensureKernel 退出重启屏障（FINAL M1）", () => {
  beforeEach(() => {
    mocks.account = null;
    mocks.port = null;
    mocks.requestPorts = [];
    mocks.handlers.clear();
    mocks.readyChainForStart = null;
    mocks.start.mockReset();
    mocks.request.mockReset();
    mocks.request.mockImplementation(async () => {
      mocks.requestPorts.push(mocks.port);
      return {
        status: 200,
        text: async () => "{}",
      } as unknown as Response;
    });
  });

  it("普通 IPC 等待退出重启完成后再发请求（不打旧端口）", async () => {
    // 账号运行时在跑：旧端口 19000；退出重启（stopLocked→引导运行时）被挂起
    mocks.account = "acct-a";
    mocks.port = 19000;
    const boot = deferred();
    mocks.start.mockImplementation(async (accountId: string | null) => {
      if (accountId === null) {
        await boot.promise;  // 重启尚未完成：旧运行时仍在退场窗口内
        mocks.account = null;
        mocks.port = 19001;
        return 19001;
      }
      mocks.account = accountId;
      mocks.port = 19002;
      return 19002;
    });
    const auth = await importAuth();
    auth.registerAuthIpc();

    // 触发退出：clearLocalState＋restartRuntime 排入引导重启（挂起）
    await mocks.handlers.get("auth:logout")!({});

    // 普通 IPC（登录页认证配置探路）：必须等待重启完成，不得打旧端口 19000
    const configRequest = mocks.handlers.get("auth:getAuthConfig")!({}) as Promise<{
      status: number;
    }>;
    await tick();
    expect(mocks.request).not.toHaveBeenCalled();

    boot.resolve();  // 引导运行时重启完成（19001）
    const result = await configRequest;
    expect(result.status).toBe(200);
    expect(mocks.requestPorts).toEqual([19001]);
  });

  it("账号启动中的 onReady 链豁免重启等待（不与排队的重启互锁）", async () => {
    mocks.account = "acct-a";
    mocks.port = 19000;
    const boot = deferred();
    mocks.start.mockImplementation(async (accountId: string | null) => {
      if (accountId === null) {
        await boot.promise;  // 退出重启排队挂起
        mocks.account = null;
        mocks.port = 19001;
        return 19001;
      }
      mocks.account = accountId;
      mocks.port = 19002;
      await mocks.readyChainForStart?.(accountId);  // 模拟 supervisor.start 内部回调 onReady 链
      return 19002;
    });
    const auth = await importAuth();
    auth.registerAuthIpc();
    mocks.readyChainForStart = async (accountId: string) => {
      // onReady 链在启动中经 kernelTicketJson 发请求；若等待排队的引导重启即互锁
      await auth.kernelTicketJson("/v1/connector-secrets", {}, {}, accountId);
    };

    await mocks.handlers.get("auth:logout")!({});  // 排入挂起的引导重启

    const session = auth.establishSession({
      account_id: "acct-b",
      email: "b@example.com",
      access_token: "access-b",
      refresh_token: "refresh-b",
      expires_in: 900,
    });
    const outcome = await Promise.race([
      session.then(() => "done"),
      tick(1000).then(() => "timeout"),
    ]);
    expect(outcome).toBe("done");
    expect(mocks.requestPorts).toEqual([19002]);  // 启动中的账号运行时即已可用

    boot.resolve();  // 收尾：排队重启完成，避免悬挂
    await tick();
  });
});