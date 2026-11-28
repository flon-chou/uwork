import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

import { loadSession, saveSession } from "../auth-session-store";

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
});
