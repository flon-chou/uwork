import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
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
  },
}));

vi.mock("electron", () => electron);

import { ensureDeviceRegistered } from "../device";
import type { KernelSupervisor } from "../kernel";

let root: string;

beforeEach(() => {
  vi.clearAllMocks();
  root = mkdtempSync(path.join(tmpdir(), "uwork-device-"));
  electron.app.getPath.mockReturnValue(root);
  electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(true);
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

function supervisorStub(): KernelSupervisor {
  const request = vi.fn(async (requestPath: string) => new Response(JSON.stringify(
    requestPath === "/v1/devices" ? { device_id: "device-a" } : {},
  ), { status: 200 }));
  return { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;
}

describe("设备身份安全存储", () => {
  it("私钥经异步加密保存且重启复用同一身份", async () => {
    const supervisor = supervisorStub();
    const first = await ensureDeviceRegistered(supervisor, "account-a", "access-token");
    const keyFile = path.join(root, "device.key");
    const cipher = readFileSync(keyFile);

    expect(cipher.toString()).not.toContain("PRIVATE KEY");
    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .resolves.toEqual(first);
    expect(readFileSync(keyFile)).toEqual(cipher);
  });

  it("并发首次初始化只生成一把设备私钥", async () => {
    const supervisor = supervisorStub();
    const [first, second] = await Promise.all([
      ensureDeviceRegistered(supervisor, "account-a", "access-token"),
      ensureDeviceRegistered(supervisor, "account-a", "access-token"),
    ]);

    expect(second.public_key_fingerprint).toBe(first.public_key_fingerprint);
    const cipher = readFileSync(path.join(root, "device.key"));
    const { result: pem } = await electron.safeStorage.decryptStringAsync(cipher);
    const publicKey = createPublicKey(createPrivateKey(pem));
    const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
    expect(createHash("sha256").update(publicKeyDer).digest("hex"))
      .toBe(first.public_key_fingerprint);
  });

  it("加密不可用时拒绝生成明文私钥", async () => {
    electron.safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(false);

    await expect(ensureDeviceRegistered(supervisorStub(), "account-a", "access-token"))
      .rejects.toThrow("safeStorage 不可用");
    expect(existsSync(path.join(root, "device.key"))).toBe(false);
  });
});
