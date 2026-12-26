/** 自定义模型 IPC：元数据经内核登记，密钥只经安全存储落盘并推送内核内存。 */

import { app, ipcMain, safeStorage } from "electron";
import {
  readCustomModelSecrets,
  writeCustomModelSecrets,
  type CustomModelSecrets,
} from "./custom-model-secrets";
import { activeAccountId, authedJsonDirect, currentBearerToken, supervisor } from "./auth";
import { GATEWAY_TOKEN_PLACEHOLDER } from "./gateway-credential";

export interface CustomModelCreateInput {
  label: string;
  provider: string;
  protocol: string;
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
  purpose?: "chat" | "embedding" | "decision";
  dimensions?: number | null;
}

const cloudOrigin = () => process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
const secretsRoot = () => app.getPath("userData");

function credentialType(protocol: string): string {
  if (protocol === "systemone") return "uwork_byok_systemone_credential";
  return protocol === "anthropic" ? "uwork_byok_anthropic_credential" : "uwork_byok_credential";
}

function credentialBaseUrl(protocol: string): string {
  if (protocol === "systemone") return `${cloudOrigin()}/api/v1/model-gateway/v1/decisions`;
  return protocol === "anthropic"
    ? `${cloudOrigin()}/api/v1/model-gateway/byok/anthropic`
    : `${cloudOrigin()}/api/v1/model-gateway/byok/v1`;
}

async function kernelJson<T>(
  accountId: string,
  url: string,
  init: RequestInit = {},
): Promise<{ status: number; body: T }> {
  const token = await currentBearerToken();
  const response = await supervisor.request(url, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body = {} as T;
  if (text !== "") {
    try {
      body = JSON.parse(text) as T;
    } catch {
      body = { detail: text } as T;
    }
  }
  return { status: response.status, body };
}

const decrypt = async (value: Buffer) => (await safeStorage.decryptStringAsync(value)).result;
const encrypt = (value: string) => safeStorage.encryptStringAsync(value);

const unpushedSecrets = new Map<string, Map<string, string>>();
let secretSync: Promise<void> | null = null;

async function loadSecrets(accountId: string): Promise<CustomModelSecrets> {
  return readCustomModelSecrets(secretsRoot(), accountId, decrypt);
}

async function pushSecret(accountId: string, modelId: string, apiKey: string): Promise<boolean> {
  const pushed = await kernelJson<Record<string, unknown>>(
    accountId,
    `/v1/custom-models/${encodeURIComponent(modelId)}/secret`,
    { method: "PUT", body: JSON.stringify({ api_key: apiKey }) },
  );
  return pushed.status === 204;
}

/** 串行补推密钥；单个失败不阻断后续模型，失败项在下次目录读取时重试。 */
async function syncSecrets(accountId: string): Promise<void> {
  if (secretSync !== null) return secretSync;
  secretSync = (async () => {
    let pending = unpushedSecrets.get(accountId);
    if (pending === undefined) {
      pending = new Map(Object.entries(await loadSecrets(accountId)));
      unpushedSecrets.set(accountId, pending);
    }
    for (const [modelId, apiKey] of pending) {
      try {
        if (await pushSecret(accountId, modelId, apiKey)) pending.delete(modelId);
      } catch {
        // 内核暂不可达：保留待推送项，不阻断其他模型。
      }
    }
    if (pending.size === 0) unpushedSecrets.delete(accountId);
  })().finally(() => {
    secretSync = null;
  });
  return secretSync;
}

async function pushAllSecrets(accountId: string | null): Promise<void> {
  if (accountId === null) {
    unpushedSecrets.clear();
    return;
  }
  // 每次内核就绪都从密文重建待推送集合，确保重启后内存密钥完整恢复。
  unpushedSecrets.delete(accountId);
  await syncSecrets(accountId);
}

export function registerCustomModelsIpc(): void {
  supervisor.onReady = pushAllSecrets;

  ipcMain.handle("customModels:list", async () => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { custom_models: [] } };
    // 启动补推可能遇到瞬时失败；读取目录前重试，避免模型可见但发送时报密钥未就绪。
    await syncSecrets(accountId);
    return kernelJson(accountId, "/v1/custom-models");
  });

  ipcMain.handle("customModels:providers", async () => {
    if (activeAccountId() === null) return { status: 401, body: { providers: [] } };
    return authedJsonDirect("/v1/me/byok/providers");
  });

  ipcMain.handle("customModels:probe", async (_e, input: {
    base_url: string;
    protocol: string;
    api_key: string;
  }) => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/byok/models", { method: "POST", body: input });
  });

  ipcMain.handle("customModels:create", async (_e, input: CustomModelCreateInput) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    const credential = await kernelJson<{ credential_id?: string }>(accountId, "/credential/", {
      method: "POST",
      body: JSON.stringify({
        data: {
          type: credentialType(input.protocol),
          api_key: GATEWAY_TOKEN_PLACEHOLDER,
          base_url: credentialBaseUrl(input.protocol),
          name: input.label,
        },
      }),
    });
    const credentialId = credential.body.credential_id;
    if ((credential.status !== 200 && credential.status !== 201) || typeof credentialId !== "string") {
      return { status: 502, body: { detail: `凭证实例创建失败（${credential.status}）` } };
    }
    const { api_key: apiKey, ...meta } = input;
    const stored = await kernelJson<Record<string, unknown>>(accountId, "/v1/custom-models", {
      method: "POST",
      body: JSON.stringify({ ...meta, credential_id: credentialId }),
    });
    if (stored.status !== 201) return stored;
    const modelId = String(stored.body.id);
    const secrets = await loadSecrets(accountId);
    secrets[modelId] = apiKey;
    await writeCustomModelSecrets(secretsRoot(), accountId, secrets, encrypt);
    let pending = unpushedSecrets.get(accountId);
    if (pending === undefined) {
      pending = new Map();
      unpushedSecrets.set(accountId, pending);
    }
    pending.set(modelId, apiKey);
    await syncSecrets(accountId);
    const pushed = !unpushedSecrets.get(accountId)?.has(modelId);
    return pushed ? stored : { status: 503, body: { ...stored.body, secret_pushed: false } };
  });

  ipcMain.handle("customModels:update", async (_e, input: {
    id: string;
    patch: Record<string, unknown>;
  }) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    return kernelJson(accountId, `/v1/custom-models/${encodeURIComponent(input.id)}`, {
      method: "PATCH",
      body: JSON.stringify(input.patch),
    });
  });

  ipcMain.handle("customModels:remove", async (_e, id: string) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    const removed = await kernelJson<Record<string, unknown>>(
      accountId,
      `/v1/custom-models/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    if (removed.status !== 204) return removed;
    const secrets = await loadSecrets(accountId);
    delete secrets[id];
    unpushedSecrets.get(accountId)?.delete(id);
    await writeCustomModelSecrets(secretsRoot(), accountId, secrets, encrypt);
    return removed;
  });
}
