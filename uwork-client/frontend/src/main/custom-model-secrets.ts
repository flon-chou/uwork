/** 自定义模型密钥：整文件加密、原子替换，明文只在内存。 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Encrypt = (value: string) => Promise<Buffer>;
export type Decrypt = (value: Buffer) => Promise<string>;
export type CustomModelSecrets = Record<string, string>;

function secretsPath(root: string, accountId: string): string {
  return path.join(root, "custom-model-keys", `${encodeURIComponent(accountId)}.enc`);
}

export async function readCustomModelSecrets(
  root: string,
  accountId: string,
  decrypt: Decrypt,
): Promise<CustomModelSecrets> {
  try {
    const parsed: unknown = JSON.parse(await decrypt(readFileSync(secretsPath(root, accountId))));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const secrets: CustomModelSecrets = {};
    for (const [id, key] of Object.entries(parsed)) {
      if (typeof key === "string" && key !== "") secrets[id] = key;
    }
    return secrets;
  } catch {
    return {};
  }
}

export async function writeCustomModelSecrets(
  root: string,
  accountId: string,
  secrets: CustomModelSecrets,
  encrypt: Encrypt,
): Promise<void> {
  const cipher = await encrypt(JSON.stringify(secrets));
  const target = secretsPath(root, accountId);
  const tmp = `${target}.tmp`;
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(tmp, cipher, { mode: 0o600 });
  renameSync(tmp, target);
}
