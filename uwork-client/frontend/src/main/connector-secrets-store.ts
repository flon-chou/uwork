/**
 * 连接器凭证本地存储（C2；§3.10 D12／US-CLI-36）：safeStorage 密文落 Electron userData
 * （`connector-secrets/{account_id}.enc`；载荷含 device_id 与 key_ref 条目），明文只在内存，
 * 按 account＋device＋key_ref 隔离；**安全存储不可用时不落盘**（拒绝明文，§1.4 红线）。
 *
 * 本模块纯 fs＋注入加解密（零 electron 导入，便于单测）；IPC 与内核推送在 capabilities-secrets.ts。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Encrypt = (value: string) => Promise<Buffer>;
export type Decrypt = (value: Buffer) => Promise<string>;

/** 单条凭证（值只在内存流转；updated_at 供授权界面展示更新时间）。 */
export interface ConnectorSecretEntry {
  value: string;
  updated_at: string;
}

export type ConnectorSecretEntries = Record<string, ConnectorSecretEntry>;

/** 读取结果：unreadable＝文件存在但无法解密（对应授权三态 invalid，须重新授权）。
 * deviceMismatch＝密文绑定的 device_id 与当前设备不一致（M7：按 invalid 处理、禁推送）；
 * pendingPush＝本机已变更但内核未同步（M6：待补推，就绪/下次变更自动重试）。 */
export interface ConnectorSecretsRead {
  entries: ConnectorSecretEntries;
  unreadable: boolean;
  deviceMismatch: boolean;
  pendingPush: boolean;
}

export interface DeclarationKey {
  key: string;
  name: string;
  description?: string;
  is_required?: boolean;
  is_secret?: boolean;
  key_ref: string;
  target: "env" | "header";
}

/** 内核声明行（GET /v1/connector-secrets；只含键名与状态，零凭证值）。 */
export interface ConnectorDeclaration {
  capability_id: string;
  mcp_type: string;
  injectable?: boolean;
  keys: DeclarationKey[];
}

export type SecretStatus = "missing" | "configured" | "invalid";

export interface SecretStatusKey extends DeclarationKey {
  status: SecretStatus;
  updated_at?: string | null;
}

export interface SecretStatusRow {
  capability_id: string;
  mcp_type: string;
  injectable: boolean;
  keys: SecretStatusKey[];
}

function secretsPath(root: string, accountId: string): string {
  return path.join(root, "connector-secrets", `${encodeURIComponent(accountId)}.enc`);
}

/** 读凭证（缺文件＝空表；存在但解密/解析失败＝unreadable，不抛）。 */
export async function readConnectorSecrets(
  root: string,
  accountId: string,
  deviceId: string,
  decrypt: Decrypt,
): Promise<ConnectorSecretsRead> {
  const target = secretsPath(root, accountId);
  if (!existsSync(target)) {
    return { entries: {}, unreadable: false, deviceMismatch: false, pendingPush: false };
  }
  try {
    const parsed: unknown = JSON.parse(await decrypt(readFileSync(target)));
    const payload =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { device_id?: unknown; entries?: unknown; pending_push?: unknown })
        : {};
    // M7：密文按 account＋device 隔离——device_id 缺失或不等于当前设备即视为无效
    const storedDevice = typeof payload.device_id === "string" ? payload.device_id : null;
    const pendingPush = payload.pending_push === true;
    if (storedDevice === null || storedDevice !== deviceId) {
      return { entries: {}, unreadable: false, deviceMismatch: true, pendingPush: false };
    }
    const entriesRaw = payload.entries;
    const entries: ConnectorSecretEntries = {};
    if (entriesRaw !== null && typeof entriesRaw === "object" && !Array.isArray(entriesRaw)) {
      for (const [keyRef, entry] of Object.entries(entriesRaw as Record<string, unknown>)) {
        if (
          entry !== null
          && typeof entry === "object"
          && typeof (entry as ConnectorSecretEntry).value === "string"
          && (entry as ConnectorSecretEntry).value !== ""
        ) {
          entries[keyRef] = {
            value: (entry as ConnectorSecretEntry).value,
            updated_at: String((entry as ConnectorSecretEntry).updated_at ?? ""),
          };
        }
      }
    }
    return { entries, unreadable: false, deviceMismatch: false, pendingPush };
  } catch {
    return { entries: {}, unreadable: true, deviceMismatch: false, pendingPush: false };
  }
}

/** 写凭证（密文原子替换：临时文件＋rename；明文不落盘）。 */
export async function writeConnectorSecrets(
  root: string,
  accountId: string,
  deviceId: string,
  entries: ConnectorSecretEntries,
  encrypt: Encrypt,
  options: { pendingPush?: boolean } = {},
): Promise<void> {
  const cipher = await encrypt(JSON.stringify({
    device_id: deviceId,
    entries,
    // M6：内核推送失败持久化待补推标记（下次就绪/变更自动重试）
    pending_push: options.pendingPush === true,
  }));
  const target = secretsPath(root, accountId);
  const tmp = `${target}.tmp`;
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, cipher, { mode: 0o600 });
  renameSync(tmp, target);
}

/**
 * 声明×本地存储 → 授权三态（§3.10）：configured（已保存）/ missing（未授权）/
 * invalid（存储存在但不可读——须重新授权；此时全部声明键按 invalid 呈现，避免误报未授权）。
 */
export function mergeSecretStatus(
  declarations: ConnectorDeclaration[],
  read: ConnectorSecretsRead,
): SecretStatusRow[] {
  return declarations.map(declaration => ({
    capability_id: declaration.capability_id,
    mcp_type: declaration.mcp_type,
    injectable: declaration.injectable !== false,
    keys: (declaration.keys ?? []).map(key => {
      const entry = read.entries[key.key_ref];
      const status: SecretStatus = read.unreadable || read.deviceMismatch
        ? "invalid"
        : entry !== undefined
          ? "configured"
          : "missing";
      return {
        ...key,
        status,
        updated_at: entry?.updated_at ?? null,
      };
    }),
  }));
}