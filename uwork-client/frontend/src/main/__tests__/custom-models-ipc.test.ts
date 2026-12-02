import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  root: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  direct: vi.fn<(url: string, init?: { method?: string; body?: unknown }) => Promise<{
    status: number;
    body: Record<string, unknown>;
  }>>(),
  onReady: null as null | ((accountId: string | null) => Promise<void>),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
  },
  app: { getPath: () => mocks.root },
  safeStorage: {
    encryptStringAsync: async (value: string) => Buffer.from(value).map((byte) => byte ^ 0x5a),
    decryptStringAsync: async (value: Buffer) => ({
      result: value.map((byte) => byte ^ 0x5a).toString(),
      shouldReEncrypt: false,
    }),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer",
  authedJsonDirect: (url: string, init?: { method?: string; body?: unknown }) => mocks.direct(url, init),
  supervisor: {
    request: (url: string, init?: RequestInit) => mocks.request(url, init),
    ticket: (accountId: string) => `ticket:${accountId}`,
    get onReady() { return mocks.onReady; },
    set onReady(value) { mocks.onReady = value; },
  },
}));

import { registerCustomModelsIpc } from "../custom-models-ipc";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

const createInput = {
  label: "我的模型",
  provider: "custom",
  protocol: "openai",
  base_url: "https://api.example.com/v1",
  upstream_model: "m-a",
  context_size: 128000,
  supports_thinking: false,
  api_key: "sk-user",
};

function response(status: number, body: Record<string, unknown> = {}): Response {
  return status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke<T>(channel: string, input?: unknown): Promise<T> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, input) as T);
}

async function storedSecrets(): Promise<Record<string, string>> {
  const encrypted = readFileSync(path.join(mocks.root, "custom-model-keys", "account-a.enc"));
  const { safeStorage } = await import("electron");
  const decrypted = await safeStorage.decryptStringAsync(encrypted);
  return JSON.parse(decrypted.result) as Record<string, string>;
}

describe("custom-models-ipc", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uw-ipc-"));
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.direct.mockReset();
    mocks.onReady = null;
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/credential/" && init?.method === "POST") {
        return response(201, { credential_id: "cred-1" });
      }
      if (url === "/v1/custom-models" && init?.method === "POST") {
        return response(201, { model_id: "byok:m1", id: "m1" });
      }
      if (url === "/v1/custom-models/m1/secret") return response(204);
      if (url === "/v1/custom-models/m1" && init?.method === "DELETE") return response(204);
      return response(404);
    });
    registerCustomModelsIpc();
  });

  afterEach(() => {
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("创建依次建凭证、登记模型、推送密钥，登记载荷不含密钥", async () => {
    const result = await invoke<IpcResult>("customModels:create", createInput);
    expect(result.status).toBe(201);

    const calls = mocks.request.mock.calls.map(([url, init]) => [url, init?.method, init?.body] as const);
    expect(calls.map(([url]) => url)).toEqual([
      "/credential/",
      "/v1/custom-models",
      "/v1/custom-models/m1/secret",
    ]);
    expect(JSON.parse(String(calls[0]?.[2]))).toEqual({
      data: {
        type: "uwork_byok_credential",
        api_key: "uwork-runtime-gateway-token",
        base_url: "http://127.0.0.1:8080/api/v1/model-gateway/byok/v1",
        name: "我的模型",
      },
    });
    expect(String(calls[1]?.[2])).not.toContain("sk-user");
    expect(calls[2]?.[1]).toBe("PUT");
    expect(JSON.parse(String(calls[2]?.[2]))).toEqual({ api_key: "sk-user" });
    expect(mocks.request.mock.calls[0]?.[1]?.headers).toMatchObject({
      "x-uwork-kernel-ticket": "ticket:account-a",
      authorization: "Bearer bearer",
    });
    expect(await storedSecrets()).toEqual({ m1: "sk-user" });
  });

  it("Anthropic 模型创建对应凭证类型与网关地址", async () => {
    await invoke("customModels:create", { ...createInput, protocol: "anthropic" });
    const payload = JSON.parse(String(mocks.request.mock.calls[0]?.[1]?.body)) as {
      data: { type: string; base_url: string };
    };
    expect(payload.data.type).toBe("uwork_byok_anthropic_credential");
    expect(payload.data.base_url).toBe("http://127.0.0.1:8080/api/v1/model-gateway/byok/anthropic");
  });

  it("探测与预设读取走登录态云端直连", async () => {
    mocks.direct.mockResolvedValueOnce({ status: 200, body: { providers: [] } });
    await expect(invoke("customModels:providers")).resolves.toEqual({ status: 200, body: { providers: [] } });
    expect(mocks.direct.mock.calls[0]?.[0]).toBe("/v1/me/byok/providers");

    mocks.direct.mockResolvedValueOnce({ status: 200, body: { models: [{ id: "m-a" }] } });
    const input = { base_url: "https://api.example.com/v1", protocol: "openai", api_key: "sk-user" };
    await expect(invoke("customModels:probe", input)).resolves.toEqual({
      status: 200,
      body: { models: [{ id: "m-a" }] },
    });
    expect(mocks.direct).toHaveBeenCalledWith("/v1/me/byok/models", { method: "POST", body: input });
  });

  it("删除模型后安全存储不再含该模型", async () => {
    await invoke("customModels:create", createInput);
    const removed = await invoke<IpcResult>("customModels:remove", "m1");
    expect(removed.status).toBe(204);
    expect(await storedSecrets()).toEqual({});
  });

  it("密钥推送失败时保留密文并返回明确未就绪状态", async () => {
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/credential/") return response(201, { credential_id: "cred-1" });
      if (url === "/v1/custom-models") return response(201, { model_id: "byok:m1", id: "m1" });
      return response(503, { detail: "内核未就绪" });
    });
    const result = await invoke<IpcResult>("customModels:create", createInput);
    expect(result).toMatchObject({ status: 503, body: { id: "m1", secret_pushed: false } });
    expect(await storedSecrets()).toEqual({ m1: "sk-user" });
  });

  it("凭证创建失败时不登记模型也不保存密钥", async () => {
    mocks.request.mockResolvedValue(response(500, { detail: "凭证创建失败" }));
    const result = await invoke<IpcResult>("customModels:create", createInput);
    expect(result.status).toBe(502);
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(() => readFileSync(path.join(mocks.root, "custom-model-keys", "account-a.enc"))).toThrow();
  });

  it("账号内核就绪时把全部已保存密钥推送到内存", async () => {
    await invoke("customModels:create", createInput);
    mocks.request.mockClear();
    expect(mocks.onReady).not.toBeNull();
    await mocks.onReady?.("account-a");
    expect(mocks.request.mock.calls.map(([url]) => url)).toEqual(["/v1/custom-models/m1/secret"]);
  });

  it("启动补推失败后读取目录会重试，避免模型可见但密钥未就绪", async () => {
    await invoke("customModels:create", createInput);
    mocks.request.mockClear();
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/custom-models/m1/secret") return response(503);
      if (url === "/v1/custom-models" && init?.method === undefined) {
        return response(200, { custom_models: [{ id: "m1" }] });
      }
      return response(404);
    });
    await mocks.onReady?.("account-a");
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/custom-models/m1/secret") return response(204);
      if (url === "/v1/custom-models" && init?.method === undefined) {
        return response(200, { custom_models: [{ id: "m1" }] });
      }
      return response(404);
    });

    await expect(invoke("customModels:list")).resolves.toMatchObject({ status: 200 });
    expect(mocks.request.mock.calls.filter(([url]) => url === "/v1/custom-models/m1/secret")).toHaveLength(2);
  });

  it("无账号就绪回调不推送密钥", async () => {
    expect(mocks.onReady).not.toBeNull();
    await mocks.onReady?.(null);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
