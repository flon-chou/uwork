/**
 * 设备身份（软件设计 §7.14；T03 §3.2）：Ed25519 密钥对只初始化一次、私钥入
 * safeStorage（OS 钥匙串）、指纹＝SHA-256(公钥 DER) hex、云端幂等登记与
 * 内核 device.json 按账号映射登记。
 *
 * 流程（§3.2：每次建立登录会话仍调用云端幂等登记/绑定，不以本地映射存在跳过）：
 * 本地密钥读取/生成（仅以「明确不存在」为初始化条件；网络/读取失败不生成新私钥）→
 * GET /v1/device/identity 预检 → 云端 POST /api/v1/devices（经内核控制面单通道透传、
 * 登录态 Bearer；唯一键 (account_id, public_key_fingerprint)，吊销不复活）→
 * 本地 POST /v1/device/identity 登记（account_id 索引）。预检失败不调用云端；
 * 任一登记阶段失败立即终止账号运行时建立。渲染层消费面随 US-CLI-67（P2）。
 */

import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";
import type { KernelSupervisor } from "./kernel";
import { dataRoot } from "./paths";

const PRIVATE_KEY_FILE = "device.key";
const DEVICE_NAME = "UWork Desktop";

export interface DeviceIdentity {
  device_id: string;
  public_key_fingerprint: string;
}

/** 已登记设备号严格读取：缺失/损坏返回 null，禁止任何账号 ID 回落。 */
export function registeredDeviceId(accountId: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(path.join(dataRoot(), "device.json"), "utf8")) as {
      accounts?: Record<string, { device_id?: unknown }>;
    };
    const value = raw.accounts?.[accountId]?.device_id;
    return typeof value === "string" && value !== "" ? value : null;
  } catch {
    return null;
  }
}

export class DeviceIdentityError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail: string,
    public readonly status: number,
    public readonly traceId?: string,
  ) {
    super(`${code}: ${detail}${traceId ? `（trace_id=${traceId}）` : ""}`);
  }
}

interface DeviceKeyPair {
  publicKeyDer: Buffer;
  fingerprint: string;
}

let keyPairInitialization: Promise<DeviceKeyPair> | null = null;

function privateKeyPath(): string {
  return path.join(app.getPath("userData"), PRIVATE_KEY_FILE);
}

export function fingerprintOf(publicKeyDer: Buffer): string {
  return createHash("sha256").update(publicKeyDer).digest("hex");
}

/** 私钥仅 OS 钥匙串（safeStorage 密文，存 Electron userData——非 UWork 数据根，§7.14 凭证红线）。 */
async function generateDeviceKeyPair(): Promise<DeviceKeyPair> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error("safeStorage 不可用：设备私钥仅存 OS 钥匙串，拒绝落明文（§7.14）");
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }));
  writeFileSync(
    privateKeyPath(),
    await safeStorage.encryptStringAsync(pem),
  );
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  return { publicKeyDer, fingerprint: fingerprintOf(publicKeyDer) };
}

/**
 * 设备密钥只初始化一次（§3.2）：仅以「明确不存在」为生成条件；
 * 密文存在但解密失败等读取异常向上抛，不生成新私钥覆盖（网络/读取失败不换钥）。
 */
async function readOrCreateKeyPair(): Promise<DeviceKeyPair> {
  const file = privateKeyPath();
  if (existsSync(file)) {
    const { result: pem } = await safeStorage.decryptStringAsync(readFileSync(file));
    // 从 PEM 重导出公钥（不重新生成密钥——物理密钥跨会话稳定，桌面-4）
    const { createPrivateKey, createPublicKey } =
      require("node:crypto") as typeof import("node:crypto");
    const publicKey = createPublicKey(createPrivateKey(pem));
    const publicKeyDer = publicKey.export({
      type: "spki",
      format: "der",
    }) as Buffer;
    return { publicKeyDer, fingerprint: fingerprintOf(publicKeyDer) };
  }
  return generateDeviceKeyPair();
}

function loadOrCreateKeyPair(): Promise<DeviceKeyPair> {
  keyPairInitialization ??= readOrCreateKeyPair().finally(() => {
    keyPairInitialization = null;
  });
  return keyPairInitialization;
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

function identityError(
  message: string,
  status: number,
  body: Record<string, unknown>,
): DeviceIdentityError {
  const nested = typeof body.detail === "object" && body.detail !== null
    ? body.detail as Record<string, unknown>
    : {};
  const code = typeof body.code === "string"
    ? body.code
    : typeof nested.code === "string" ? nested.code : "DEVICE_REGISTRATION_FAILED";
  const detail = typeof body.detail === "string"
    ? body.detail
    : typeof nested.message === "string" ? nested.message : message;
  const trace = body.trace_id ?? nested.trace_id;
  return new DeviceIdentityError(
    code,
    detail,
    status,
    typeof trace === "string" ? trace : undefined,
  );
}

/** 确保本机设备身份并按账号绑定云端设备：登录与恢复共用唯一链路（云端幂等，§3.2）。 */
export async function ensureDeviceRegistered(
  supervisor: KernelSupervisor,
  accountId: string,
  accessToken: string,
): Promise<DeviceIdentity> {
  try {
    return await ensureDeviceRegisteredInner(supervisor, accountId, accessToken);
  } catch (error) {
    if (error instanceof DeviceIdentityError) throw error;
    throw new DeviceIdentityError(
      "DEVICE_REGISTRATION_FAILED",
      error instanceof Error ? error.message : "设备身份登记失败",
      502,
    );
  }
}

async function ensureDeviceRegisteredInner(
  supervisor: KernelSupervisor,
  accountId: string,
  accessToken: string,
): Promise<DeviceIdentity> {
  const { publicKeyDer, fingerprint } = await loadOrCreateKeyPair();
  const preflight = await kernelJson(
    supervisor,
    accountId,
    `/v1/device/identity?account_id=${encodeURIComponent(accountId)}`,
    { method: "GET" },
  );
  if (preflight.status !== 404) {
    if (preflight.status !== 200) {
      throw identityError("本地设备身份预检失败", preflight.status, preflight.body);
    }
    if (preflight.body.public_key_fingerprint !== fingerprint) {
      throw new DeviceIdentityError(
        "LOCAL_DEVICE_IDENTITY_MISMATCH",
        "本地 device.json 公钥指纹与当前应用身份不一致",
        409,
        crypto.randomUUID(),
      );
    }
  }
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
    throw identityError("设备注册失败", registered.status, registered.body);
  }
  const stored = await kernelJson(supervisor, accountId, "/v1/device/identity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      account_id: accountId,
      device_id: registered.body.device_id,
      public_key_fingerprint: fingerprint,
    }),
  });
  if (stored.status !== 200) {
    throw identityError("device.json 登记失败", stored.status, stored.body);
  }
  return {
    device_id: String(registered.body.device_id),
    public_key_fingerprint: fingerprint,
  };
}
