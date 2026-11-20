/**
 * 设备身份（软件设计 §7.14；Task 5）：Ed25519 密钥对生成、私钥入 safeStorage（OS 钥匙串）、
 * 指纹＝SHA-256(公钥 DER) hex、云端注册调用与内核 device.json 登记。
 *
 * 注册流程：无 device.json 才注册（幂等）；主进程在登录会话建立后执行，
 * 云端 POST /api/v1/devices（经内核控制面单通道透传、登录态 Bearer）→
 * 内核票据通道 POST /v1/device/identity 落盘。渲染层消费面随 US-CLI-67（P2）。
 */

import { createHash, generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";
import type { KernelSupervisor } from "./kernel";

const PRIVATE_KEY_FILE = "device.key";
const DEVICE_NAME = "UWork Desktop";

export interface DeviceIdentity {
  device_id: string;
  public_key_fingerprint: string;
}

export function fingerprintOf(publicKeyDer: Buffer): string {
  return createHash("sha256").update(publicKeyDer).digest("hex");
}

/** 私钥仅 OS 钥匙串（safeStorage 密文，存 Electron userData——非 UWork 数据根，§7.14 凭证红线）。 */
export function generateDeviceKeyPair(): { publicKeyDer: Buffer; fingerprint: string } {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("safeStorage 不可用：设备私钥仅存 OS 钥匙串，拒绝落明文（§7.14）");
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }));
  writeFileSync(
    path.join(app.getPath("userData"), PRIVATE_KEY_FILE),
    safeStorage.encryptString(pem),
  );
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  return { publicKeyDer, fingerprint: fingerprintOf(publicKeyDer) };
}

async function kernelJson(
  supervisor: KernelSupervisor,
  accountId: string,
  requestPath: string,
  init: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers(init.headers);
  headers.set("x-uwork-kernel-ticket", supervisor.ticket(accountId));
  const response = await supervisor.request(requestPath, { ...init, headers });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { detail: text };
    }
  }
  return { status: response.status, body: parsed };
}

/** 确保本机设备身份：已登记直接回读，否则生成密钥对→云端注册→内核落盘。 */
export async function ensureDeviceRegistered(
  supervisor: KernelSupervisor,
  accountId: string,
  accessToken: string,
): Promise<DeviceIdentity> {
  const existing = await kernelJson(supervisor, accountId, "/v1/device/identity", { method: "GET" });
  if (existing.status === 200) {
    return existing.body as unknown as DeviceIdentity;
  }
  const { publicKeyDer, fingerprint } = generateDeviceKeyPair();
  const registered = await kernelJson(supervisor, accountId, "/v1/devices", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      name: DEVICE_NAME,
      platform: process.platform,
      public_key: publicKeyDer.toString("base64"),
      public_key_fingerprint: fingerprint,
    }),
  });
  if (registered.status !== 200 || typeof registered.body.device_id !== "string") {
    throw new Error(`设备注册失败：HTTP ${registered.status}`);
  }
  const stored = await kernelJson(supervisor, accountId, "/v1/device/identity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      device_id: registered.body.device_id,
      public_key_fingerprint: fingerprint,
    }),
  });
  if (stored.status !== 200) {
    throw new Error(`device.json 登记失败：HTTP ${stored.status}`);
  }
  return stored.body as unknown as DeviceIdentity;
}
