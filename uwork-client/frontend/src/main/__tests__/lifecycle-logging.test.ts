import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEY_A = "qz4m2xk7ab3c";
const KEY_B = "t35mr2rnnqxc";

const mocks = vi.hoisted(() => ({
  root: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  appHandlers: new Map<string, (...args: unknown[]) => void>(),
  start: vi.fn(async () => 18100),
  request: vi.fn(),
  pushAuthState: vi.fn(async () => {}),
  ensureDeviceRegistered: vi.fn(async () => ({ device_id: "device-a" })),
  issueGatewayToken: vi.fn(async () => ({ id: "gw", token: "gateway-secret-token" })),
  checkForUpdate: vi.fn(),
  downloadAndVerify: vi.fn(),
  launchInstaller: vi.fn(() => ({ ok: true })),
  stop: vi.fn(async () => {}),
  quit: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: () => "/tmp/uwork-lifecycle",
    getVersion: () => "0.1.0",
    on: (event: string, handler: (...args: unknown[]) => void) => {
      mocks.appHandlers.set(event, handler);
    },
    setAsDefaultProtocolClient: vi.fn(),
    quit: mocks.quit,
  },
  safeStorage: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
    on: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => null,
  },
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 1 })),
  },
  Notification: class {
    static isSupported() { return false; }
    on() {}
    show() {}
    close() {}
  },
}));
vi.mock("../paths", () => ({
  dataRoot: () => mocks.root,
  logsDir: () => `${mocks.root}/logs`,
  crashDir: () => `${mocks.root}/crash`,
  tmpDir: () => `${mocks.root}/tmp`,
  updateStagingDir: () => `${mocks.root}/cache/update-staging`,
  localDataClearFile: () => `${mocks.root}/local-data-clear.json`,
}));
vi.mock("../kernel", () => ({
  KernelSupervisor: class {
    account: string | null = null;
    start = mocks.start;
    stop = mocks.stop;
    request = mocks.request;
    ticket = () => "kernel-ticket";
    pushAuthState = mocks.pushAuthState;
  },
}));
vi.mock("../device", () => ({ ensureDeviceRegistered: mocks.ensureDeviceRegistered }));
vi.mock("../auth-session-store", () => ({
  clearSession: vi.fn(async () => {}),
  invalidateSessionWrites: vi.fn(),
  loadSession: vi.fn(async () => null),
  saveSession: vi.fn(async () => true),
}));
vi.mock("../gateway-token", () => ({
  decryptGatewayToken: vi.fn(async () => null),
  encryptGatewayToken: vi.fn(async () => {}),
  issueGatewayToken: mocks.issueGatewayToken,
  revokeGatewayToken: vi.fn(),
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn(async () => "cred-a") }));
vi.mock("../settings", () => ({
  loadDeviceSettings: vi.fn(() => ({
    settings: { notifications: { enabled: true, enabled_types: [], dnd_window: null } },
  })),
  saveDeviceSettings: vi.fn(),
  setDocumentsDirectoryProvider: vi.fn(),
  removeAccountComposerMappings: vi.fn(),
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
  performLogout: vi.fn(
    async (deps: {
      currentAccountId: () => string | null;
      accessTokenFor: (accountId: string) => string | null;
      clearLocalState: (accountId: string | null) => void;
      restartRuntime: () => void;
      revokeRemote: (accessToken: string) => Promise<boolean>;
    }) => {
      const accountId = deps.currentAccountId();
      const token = accountId === null ? null : deps.accessTokenFor(accountId);
      deps.clearLocalState(accountId);
      deps.restartRuntime();
      const remoteConfirmed = token === null ? false : await deps.revokeRemote(token);
      return { logged_out: true, remote_confirmed: remoteConfirmed };
    },
  ),
}));
vi.mock("../installer-launch", () => ({ launchInstaller: mocks.launchInstaller }));
vi.mock("../updater", () => ({
  CURRENT_VERSION: "0.1.0",
  STARTUP_DELAY_MS: 30_000,
  UPDATE_CHANNEL: "stable",
  checkForUpdate: mocks.checkForUpdate,
  decideNextCheck: () => true,
  downloadAndVerify: mocks.downloadAndVerify,
  reverifyPendingPackage: vi.fn(async () => ({ ok: true })),
}));

function readMainLog(): string {
  return readFileSync(path.join(mocks.root, "logs", "main.log"), "utf8");
}

describe("主进程生命周期固定 INFO 行", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-lifecycle-"));
    mocks.handlers.clear();
    mocks.appHandlers.clear();
    vi.clearAllMocks();
    delete process.env.UWORK_LOG_LEVEL;
    delete process.env.UWORK_UPDATE_FEED;
    delete process.env.UWORK_SERVER_URL;
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.UWORK_UPDATE_FEED;
    delete process.env.UWORK_SERVER_URL;
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("登录、切号、登出写固定 INFO 行，不含令牌与邮箱", async () => {
    const auth = await import("../auth");
    auth.registerAuthIpc();

    const login = async (accountId: string, email: string): Promise<void> => {
      mocks.request.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            account_id: accountId,
            email,
            access_token: "login-secret-token",
            refresh_token: "refresh-secret-token",
            expires_in: 900,
          }),
          { status: 200 },
        ),
      );
      const handler = mocks.handlers.get("auth:login");
      const result = await handler?.({}, { email, password: "password-secret" });
      expect(result).toMatchObject({ status: 200 });
    };

    await login(KEY_A, "alice@example.com");
    await login(KEY_B, "bob@example.com");
    const logout = mocks.handlers.get("auth:logout");
    await logout?.();

    const content = readMainLog();
    expect(content).toContain(`INFO main auth.login account_key=${KEY_A}`);
    expect(content).toContain(`INFO main auth.login account_key=${KEY_B}`);
    expect(content).toContain(
      `INFO main auth.account_switch from_account_key=${KEY_A} to_account_key=${KEY_B}`,
    );
    expect(content).toContain(`INFO main auth.logout account_key=${KEY_B}`);
    expect(content).toContain("INFO main auth.logout_result logged_out=true remote_confirmed=true");
    for (const forbidden of [
      "alice@example.com",
      "bob@example.com",
      "login-secret-token",
      "refresh-secret-token",
      "password-secret",
      "gateway-secret-token",
    ]) {
      expect(content).not.toContain(forbidden);
    }
  });

  it("协议唤起写固定 INFO 行，不含 token 与 URL", async () => {
    const invite = await import("../invite");
    invite.registerInviteProtocol();
    const openUrl = mocks.appHandlers.get("open-url");
    expect(openUrl).toBeDefined();
    openUrl?.({ preventDefault: vi.fn() }, "uwork://invite?token=invite-secret-token");

    const content = readMainLog();
    expect(content).toContain("INFO main invite.protocol_open source=open-url has_token=true");
    expect(content).not.toContain("invite-secret-token");
    expect(content).not.toContain("uwork://");
  });

  it("更新检查、下载与安装开始写固定 INFO 行，不含 URL 与路径", async () => {
    process.env.UWORK_UPDATE_FEED = "https://updates.example.com/feed.json?token=feed-secret";
    mocks.checkForUpdate.mockResolvedValue({
      status: "available",
      version: "9.9.9",
      notes: "marker-notes",
      channel: "stable",
    });
    mocks.downloadAndVerify.mockResolvedValue({
      status: "ready",
      version: "9.9.9",
      file: "/tmp/secret-path/uwork-9.9.9.zip",
    });

    const updaterIpc = await import("../updater-ipc");
    updaterIpc.registerUpdaterIpc({
      isAuthorized: () => false,
      authorizeExit: async () => true,
      requestQuit: async () => {},
      finishQuit: () => mocks.quit(),
    });
    const checked = await mocks.handlers.get("updater:checkNow")?.();
    expect(checked).toMatchObject({ status: "available", version: "9.9.9" });
    const downloaded = await mocks.handlers.get("updater:download")?.();
    expect(downloaded).toMatchObject({ status: "ready" });
    const installed = await mocks.handlers.get("updater:installConfirmed")?.();
    expect(installed).toMatchObject({ status: "confirmed" });
    expect(mocks.launchInstaller).toHaveBeenCalled();
    expect(mocks.stop).toHaveBeenCalled();
    expect(mocks.quit).toHaveBeenCalled();

    const content = readMainLog();
    expect(content).toContain(
      "INFO main updater.check trigger=manual status=available version=9.9.9",
    );
    expect(content).toContain("INFO main updater.download status=ready version=9.9.9");
    expect(content).toContain("INFO main updater.install_start");
    expect(content).not.toContain("feed-secret");
    expect(content).not.toContain("updates.example.com");
    expect(content).not.toContain("/tmp/secret-path");
    expect(content).not.toContain("marker-notes");
  });
});
