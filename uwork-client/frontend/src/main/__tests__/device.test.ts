import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

import { ensureDeviceRegistered, registeredDeviceId } from "../device";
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
  let localFingerprint: string | undefined;
  const request = vi.fn(async (requestPath: string, init?: RequestInit) => {
    if (requestPath.startsWith("/v1/device/identity") && init?.method === "GET") {
      return localFingerprint
        ? new Response(JSON.stringify({
          public_key_fingerprint: localFingerprint,
          device_id: "device-a",
          registered: true,
        }), { status: 200 })
        : new Response(JSON.stringify({ detail: "设备身份未登记" }), { status: 404 });
    }
    if (requestPath === "/v1/devices") {
      const body = JSON.parse(String(init?.body)) as { public_key_fingerprint: string };
      localFingerprint = body.public_key_fingerprint;
      return new Response(JSON.stringify({ device_id: "device-a" }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  });
  return { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;
}

describe("已登记设备号严格读取", () => {
  const previousRoot = process.env.UWORK_DATA_ROOT;

  afterEach(() => {
    if (previousRoot === undefined) delete process.env.UWORK_DATA_ROOT;
    else process.env.UWORK_DATA_ROOT = previousRoot;
  });

  it("缺失/损坏 device.json 返回 null，不以账号 ID 冒充设备 ID", () => {
    process.env.UWORK_DATA_ROOT = root;
    expect(registeredDeviceId("account-a")).toBeNull();
    writeFileSync(path.join(root, "device.json"), "{broken", "utf8");
    expect(registeredDeviceId("account-a")).toBeNull();
  });

  it("已登记账号返回真实设备号", () => {
    process.env.UWORK_DATA_ROOT = root;
    writeFileSync(path.join(root, "device.json"), JSON.stringify({
      public_key_fingerprint: "fp",
      accounts: { "account-a": { device_id: "device-real" } },
    }), "utf8");
    expect(registeredDeviceId("account-a")).toBe("device-real");
    expect(registeredDeviceId("account-b")).toBeNull();
  });
});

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

  it("登记失败后重试成功（同一密钥身份，可继续建立账号运行时）", async () => {
    const base = supervisorStub();
    const baseRequest = base.request as (requestPath: string, init?: RequestInit) => Promise<Response>;
    let failPreflight = true;
    const supervisor = {
      ticket: () => "kernel-ticket",
      request: vi.fn(async (requestPath: string, init?: RequestInit) => {
        if (failPreflight && requestPath.startsWith("/v1/device/identity")
          && init?.method === "GET") {
          failPreflight = false;
          throw new Error("offline");
        }
        return baseRequest(requestPath, init);
      }),
    } as unknown as KernelSupervisor;

    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .rejects.toMatchObject({ code: "DEVICE_REGISTRATION_FAILED" });
    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .resolves.toMatchObject({ device_id: "device-a" });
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

  it("本地指纹冲突时云端注册调用次数为 0", async () => {
    const request = vi.fn(async (_path: string) => new Response(JSON.stringify({
      public_key_fingerprint: "00".repeat(32),
      device_id: "old-device",
      registered: true,
    }), { status: 200 }));
    const supervisor = { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;

    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .rejects.toMatchObject({
        code: "LOCAL_DEVICE_IDENTITY_MISMATCH",
        status: 409,
      });
    expect(request.mock.calls.some(([path]) => path === "/v1/devices")).toBe(false);
  });

  it("本地 409 保留 code/detail/trace_id", async () => {
    const request = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === "/v1/device/identity" && init?.method === "GET") {
        return new Response(JSON.stringify({ detail: "设备身份未登记" }), { status: 404 });
      }
      if (path === "/v1/devices") {
        return new Response(JSON.stringify({ device_id: "device-a" }), { status: 200 });
      }
      return new Response(JSON.stringify({
        detail: {
          code: "LOCAL_DEVICE_ACCOUNT_CONFLICT",
          message: "该账号已登记其他云端设备",
          trace_id: "devtrace123",
        },
      }), { status: 409 });
    });
    const supervisor = { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;

    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .rejects.toMatchObject({
        code: "LOCAL_DEVICE_ACCOUNT_CONFLICT",
        detail: "该账号已登记其他云端设备",
        traceId: "devtrace123",
        status: 409,
      });
  });

  it("云端 409 保留 code/detail/trace_id", async () => {
    const request = vi.fn(async (path: string) => path === "/v1/device/identity"
      ? new Response(JSON.stringify({ detail: "设备身份未登记" }), { status: 404 })
      : new Response(JSON.stringify({
        code: "DEVICE_REVOKED",
        title: "Conflict",
        detail: "该设备已被吊销",
        trace_id: "cloudtrace123",
      }), { status: 409 }));
    const supervisor = { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;

    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .rejects.toMatchObject({
        code: "DEVICE_REVOKED",
        detail: "该设备已被吊销",
        traceId: "cloudtrace123",
        status: 409,
      });
  });

  it("预检网络失败时不调用云端注册，并聚合为显式登记失败码", async () => {
    const request = vi.fn(async (_path: string) => { throw new Error("offline"); });
    const supervisor = { ticket: () => "kernel-ticket", request } as unknown as KernelSupervisor;

    await expect(ensureDeviceRegistered(supervisor, "account-a", "access-token"))
      .rejects.toMatchObject({ code: "DEVICE_REGISTRATION_FAILED", status: 502 });
    expect(request.mock.calls.some(([path]) => path === "/v1/devices")).toBe(false);
  });
});
