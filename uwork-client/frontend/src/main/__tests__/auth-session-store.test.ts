import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
  app: { getPath: vi.fn() },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(),
    encryptStringAsync: vi.fn(),
    decryptStringAsync: vi.fn(),
    getSelectedStorageBackend: vi.fn(),
  },
}));

vi.mock("electron", () => electron);

import { clearSession, loadSession, saveSession } from "../auth-session-store";

const session = {
  account_id: "account-a",
  email: "a@example.com",
  display_name: "冯工",
  refresh_token: "refresh-secret",
};
let root: string;

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), "uwork-auth-session-"));
  electron.app.getPath.mockReturnValue(root);
  electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(true);
  electron.safeStorage.getSelectedStorageBackend.mockReturnValue("gnome_libsecret");
  electron.safeStorage.encryptStringAsync.mockImplementation(async (value: string) =>
    Buffer.from(value).map((byte) => byte ^ 0x5a),
  );
  electron.safeStorage.decryptStringAsync.mockImplementation(async (value: Buffer) => ({
    result: value.map((byte) => byte ^ 0x5a).toString(),
    shouldReEncrypt: false,
  }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("持久会话安全存储", () => {
  it("会话经异步加密落盘并可恢复", async () => {
    await expect(saveSession(session)).resolves.toBe(true);

    const raw = readFileSync(path.join(root, "auth-session.enc"));
    expect(raw.toString()).not.toContain(session.refresh_token);
    await expect(loadSession()).resolves.toEqual(session);
    expect((await loadSession())?.display_name).toBe("冯工");
  });

  it("异步加密不可用时不落盘", async () => {
    electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(false);

    await expect(saveSession(session)).resolves.toBe(false);
    await expect(loadSession()).resolves.toBeNull();
    expect(existsSync(path.join(root, "auth-session.enc"))).toBe(false);
  });

  it("Linux basic_text 后端不持久化会话", async () => {
    electron.safeStorage.getSelectedStorageBackend.mockReturnValue("basic_text");

    await expect(saveSession(session)).resolves.toBe(false);
    await expect(loadSession()).resolves.toBeNull();
    expect(existsSync(path.join(root, "auth-session.enc"))).toBe(false);
  });

  it("加密不可用保存新账号时退役旧密文文件，恢复可用后不复活旧账号", async () => {
    await expect(saveSession(session)).resolves.toBe(true);
    electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(false);

    await expect(saveSession({
      account_id: "account-b", email: "b@example.com", refresh_token: "refresh-b",
    })).resolves.toBe(false);
    expect(existsSync(path.join(root, "auth-session.enc"))).toBe(false);

    electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(true);
    await expect(loadSession()).resolves.toBeNull();
  });

  it("过期写代际退役旧文件不得删除后到新登录凭据", async () => {
    let releaseOld!: (value: boolean) => void;
    let oldStarted = false;
    const oldAvailability = new Promise<boolean>((resolve) => { releaseOld = resolve; });
    electron.safeStorage.isAsyncEncryptionAvailable.mockImplementationOnce(() => {
      oldStarted = true;
      return oldAvailability;
    });
    const staleSave = saveSession({
      account_id: "account-old", email: "old@example.com", refresh_token: "r-old",
    });
    await waitFor(() => oldStarted);
    const fresh = {
      account_id: "account-new", email: "new@example.com", refresh_token: "r-new",
    };
    await expect(saveSession(fresh)).resolves.toBe(true);

    releaseOld(false);
    await expect(staleSave).resolves.toBe(false);
    await expect(loadSession()).resolves.toEqual(fresh);
  });

  it("退役旧密文失败向调用方报错，不伪装成仅内存保存成功", async () => {
    const target = path.join(root, "auth-session.enc");
    mkdirSync(target, { recursive: true });
    electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(false);

    await expect(saveSession(session)).rejects.toThrow();
    expect(existsSync(target)).toBe(true);
  });
});

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 40 && !check(); i += 1) await Promise.resolve();
}

describe("持久会话写入提交边界", () => {
  it("退出 clearSession 后迟到的加密写不得重建恢复凭据", async () => {
    let releaseEncrypt!: (value: Buffer) => void;
    let encryptStarted = false;
    const pendingEncrypt = new Promise<Buffer>((resolve) => { releaseEncrypt = resolve; });
    electron.safeStorage.encryptStringAsync.mockImplementationOnce(() => {
      encryptStarted = true;
      return pendingEncrypt;
    });
    const saving = saveSession({ ...session, refresh_token: "late-r" });
    await waitFor(() => encryptStarted);
    await clearSession();
    releaseEncrypt(Buffer.from("late-cipher"));
    await expect(saving).resolves.toBe(false);
    expect(existsSync(path.join(root, "auth-session.enc"))).toBe(false);
    await expect(loadSession()).resolves.toBeNull();
  });

  it("更早挂起的写入不得覆盖新登录的持久凭据", async () => {
    let releaseEncrypt!: (value: Buffer) => void;
    let encryptStarted = false;
    const pendingEncrypt = new Promise<Buffer>((resolve) => { releaseEncrypt = resolve; });
    electron.safeStorage.encryptStringAsync.mockImplementationOnce(() => {
      encryptStarted = true;
      return pendingEncrypt;
    });
    const savingOld = saveSession({
      account_id: "account-old", email: "old@example.com", refresh_token: "r-old",
    });
    await waitFor(() => encryptStarted);
    const savingNew = saveSession({
      account_id: "account-new", email: "new@example.com", refresh_token: "r-new",
    });
    await expect(savingNew).resolves.toBe(true);
    releaseEncrypt(Buffer.from("old-cipher"));
    await expect(savingOld).resolves.toBe(false);
    await expect(loadSession()).resolves.toEqual({
      account_id: "account-new", email: "new@example.com", refresh_token: "r-new",
    });
  });
});
