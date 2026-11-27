/** 账号专属网关令牌：safeStorage 密文、原子替换、空闲期重签吊销。 */

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface GatewayToken {
  id: string;
  token: string;
}

type Encrypt = (value: string) => Promise<Buffer>;
type Decrypt = (value: Buffer) => Promise<string>;
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function tokenPath(root: string, accountId: string): string {
  return path.join(root, "gateway-tokens", `${encodeURIComponent(accountId)}.enc`);
}

export async function encryptGatewayToken(
  root: string, accountId: string, token: GatewayToken, encrypt: Encrypt,
): Promise<void> {
  const target = tokenPath(root, accountId);
  const tmp = `${target}.tmp`;
  const cipher = await encrypt(JSON.stringify(token));
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(tmp, cipher);
  renameSync(tmp, target);
}

export async function decryptGatewayToken(
  root: string, accountId: string, decrypt: Decrypt,
): Promise<GatewayToken | null> {
  try {
    const parsed = JSON.parse(await decrypt(readFileSync(tokenPath(root, accountId)))) as GatewayToken;
    return typeof parsed.id === "string" && typeof parsed.token === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export function revokeGatewayToken(root: string, accountId: string): void {
  rmSync(tokenPath(root, accountId), { force: true });
}

export async function issueGatewayToken(
  accountId: string,
  cloudOrigin: string,
  loginToken: string,
  deviceId: string,
  fetchFn: FetchLike,
  pushAuthState: (partial: { gateway_token: string }) => Promise<void>,
  previous?: GatewayToken | null,
): Promise<GatewayToken> {
  const response = await fetchFn(`${cloudOrigin}/api/v1/gateway-tokens`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${loginToken}` },
    body: JSON.stringify({ device_id: deviceId }),
  });
  const body = await response.json() as { id?: string; token?: string; detail?: string };
  if (response.status !== 200 || typeof body.id !== "string" || typeof body.token !== "string") {
    throw new Error(`网关令牌签发失败：${body.detail ?? response.status}`);
  }
  const next = { id: body.id, token: body.token };
  await pushAuthState({ gateway_token: next.token });
  if (previous !== null && previous !== undefined) {
    const revoked = await fetchFn(
      `${cloudOrigin}/api/v1/gateway-tokens/${encodeURIComponent(previous.id)}`,
      { method: "DELETE", headers: { authorization: `Bearer ${loginToken}` } },
    );
    if (revoked.status !== 404 && !revoked.ok) {
      throw new Error(`旧网关令牌吊销失败（${revoked.status}），请重试吊销`);
    }
  }
  return next;
}
