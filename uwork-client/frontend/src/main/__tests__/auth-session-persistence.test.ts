import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RestoreResult } from "../auth-restore";

const mocks = vi.hoisted(() => {
  const state = {
    root: "",
    encryptionAvailable: true,
    backend: "gnome_libsecret",
  };
  return {
    state,
    ensureDeviceRegistered: vi.fn(),
    issueGatewayToken: vi.fn(),
    start: vi.fn(),
    pushAuthState: vi.fn(),
    request: vi.fn(),
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    safeStorage: {
      isAsyncEncryptionAvailable: vi.fn(async () => state.encryptionAvailable),
      getSelectedStorageBackend: vi.fn(() => state.backend),
      encryptStringAsync: vi.fn(async (value: string) =>
        Buffer.from(Buffer.from(value).map((byte) => byte ^ 0x5a))),
      decryptStringAsync: vi.fn(async (value: Buffer) => ({
        result: Buffer.from(value).map((byte) => byte ^ 0x5a).toString(),
        shouldReEncrypt: false,
      })),
    },
  };
});

vi.mock("electron", () => ({
  app: { getPath: () => mocks.state.root, isPackaged: false },
  safeStorage: mocks.safeStorage,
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
vi.mock("../gateway-token", () => ({
  decryptGatewayToken: vi.fn(async () => null),
  encryptGatewayToken: vi.fn(async () => {}),
  issueGatewayToken: mocks.issueGatewayToken,
  revokeGatewayToken: vi.fn(),
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn(async () => "cred-a") }));
vi.mock("../settings", () => ({
  loadDeviceSettings: vi.fn(() => ({ settings: {} })),
  saveDeviceSettings: vi.fn(),
}));
vi.mock("../human-verification", () => ({
  cancelHumanVerification: vi.fn(),
  openHumanVerificationWindow: vi.fn(),
  submitHumanVerificationToken: vi.fn(),
}));

type AuthModule = typeof import("../auth");
type StoreModule = typeof import("../auth-session-store");

async function loadModules(): Promise<{ auth: AuthModule; store: StoreModule }> {
  vi.resetModules();
  const auth = await import("../auth");
  const store = await import("../auth-session-store");
  mocks.handlers.clear();
  auth.registerAuthIpc();
  return { auth, store };
}

function refreshTokens(): string[] {
  return mocks.request.mock.calls.map(([, init]) => {
    const body = (init as { body?: string } | undefined)?.body;
    return body === undefined ? null : (JSON.parse(body) as { refresh_token?: string }).refresh_token;
  }).filter((token): token is string => typeof token === "string");
}

const filePath = (): string => path.join(mocks.state.root, "auth-session.enc");

describe("内存会话所有者与持久边界", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.root = mkdtempSync(path.join(tmpdir(), "uwork-auth-persist-"));
    mocks.state.encryptionAvailable = true;
    mocks.state.backend = "gnome_libsecret";
    mocks.ensureDeviceRegistered.mockResolvedValue({ device_id: "device-a" });
    mocks.issueGatewayToken.mockResolvedValue({ id: "gw-1", token: "gateway-secret" });
    mocks.start.mockResolvedValue(18100);
    mocks.pushAuthState.mockResolvedValue(undefined);
    mocks.request.mockImplementation(async (_path: string, init?: RequestInit) => {
      const raw = typeof init?.body === "string" ? JSON.parse(init.body) as { refresh_token?: string } : {};
      const token = raw.refresh_token ?? "";
      return new Response(JSON.stringify({
        access_token: `access-for-${token}`,
        refresh_token: `rotated-${token}`,
        expires_in: 900,
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
  });

  afterEach(() => {
    rmSync(mocks.state.root, { recursive: true, force: true });
  });

  it("加密暂不可用登录 B 后恢复：退役旧 A 文件，两次恢复都只认内存 B", async () => {
    const { auth, store } = await loadModules();
    await expect(store.saveSession({
      account_id: "acct-a", email: "a@a.c", refresh_token: "ra-old",
    })).resolves.toBe(true);
    expect(existsSync(filePath())).toBe(true);

    mocks.state.encryptionAvailable = false;
    const persistence = await auth.establishSession({
      account_id: "acct-b",
      email: "b@b.c",
      access_token: "b-access",
      refresh_token: "rb-mem",
      expires_in: 900,
    }, "b@b.c");
    expect(persistence).toBe("memory_only");
    expect(auth.activeAccountId()).toBe("acct-b");
    expect(await auth.currentBearerToken()).toBe("b-access");
    expect(existsSync(filePath())).toBe(false);

    const stillUnavailable = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(stillUnavailable).toMatchObject({
      account: { account_id: "acct-b", email: "b@b.c" },
      restore_status: "restored",
      session_persistence: "memory_only",
    });
    expect(existsSync(filePath())).toBe(false);

    mocks.state.encryptionAvailable = true;
    const restored = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restored).toMatchObject({
      account: { account_id: "acct-b", email: "b@b.c" },
      restore_status: "restored",
      session_persistence: "encrypted",
    });
    expect(refreshTokens()).toEqual(["rb-mem", "rotated-rb-mem"]);
    await expect(store.loadSession()).resolves.toMatchObject({
      account_id: "acct-b",
      email: "b@b.c",
      refresh_token: "rotated-rotated-rb-mem",
    });
    expect(auth.activeAccountId()).toBe("acct-b");
  });

  it("内存 B 有效而磁盘仍可解出 A 时，恢复以当前所有者为先并用 B 覆盖持久文件", async () => {
    const { auth, store } = await loadModules();
    mocks.state.encryptionAvailable = false;
    await auth.establishSession({
      account_id: "acct-b",
      email: "b@b.c",
      access_token: "b-access",
      refresh_token: "rb-mem",
      expires_in: 900,
    }, "b@b.c");

    mocks.state.encryptionAvailable = true;
    await expect(store.saveSession({
      account_id: "acct-a", email: "a@a.c", refresh_token: "ra-disk",
    })).resolves.toBe(true);
    expect((await store.loadSession())?.account_id).toBe("acct-a");

    const restored = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restored).toMatchObject({
      account: { account_id: "acct-b", email: "b@b.c" },
      restore_status: "restored",
      session_persistence: "encrypted",
    });
    expect(refreshTokens()).toEqual(["rb-mem"]);
    await expect(store.loadSession()).resolves.toMatchObject({
      account_id: "acct-b",
      refresh_token: "rotated-rb-mem",
    });
    expect(auth.activeAccountId()).toBe("acct-b");
    expect(await auth.currentBearerToken()).toBe("access-for-rb-mem");
  });

  it("旧 A 文件退役且 B 未持久时，真正冷启动无持久凭据仍返回登出", async () => {
    const { auth, store } = await loadModules();
    await expect(store.saveSession({
      account_id: "acct-a", email: "a@a.c", refresh_token: "ra-old",
    })).resolves.toBe(true);
    mocks.state.encryptionAvailable = false;
    await auth.establishSession({
      account_id: "acct-b",
      email: "b@b.c",
      access_token: "b-access",
      refresh_token: "rb-mem",
      expires_in: 900,
    }, "b@b.c");
    expect(existsSync(filePath())).toBe(false);

    mocks.state.encryptionAvailable = true;
    const cold = await loadModules();
    const restored = await mocks.handlers.get("auth:restore")!({}) as RestoreResult;
    expect(restored).toEqual({ account: null, restore_status: "logged_out" });
    expect(cold.auth.activeAccountId()).toBeNull();
  });

  it("切账号时退役旧文件失败按登录失败返回，不伪装 B 已成功", async () => {
    const { auth } = await loadModules();
    mkdirSync(filePath(), { recursive: true });
    mocks.state.encryptionAvailable = false;

    await expect(auth.establishSession({
      account_id: "acct-b",
      email: "b@b.c",
      access_token: "b-access",
      refresh_token: "rb-mem",
      expires_in: 900,
    }, "b@b.c")).rejects.toThrow();
    expect(auth.activeAccountId()).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.issueGatewayToken).not.toHaveBeenCalled();
  });
});
