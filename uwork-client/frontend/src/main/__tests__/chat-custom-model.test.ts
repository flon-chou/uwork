import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  ensureGatewayCredential: vi.fn(async () => "cred-platform"),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
  },
  BrowserWindow: { fromId: () => null },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));
vi.mock("../gateway-credential", () => ({
  ensureGatewayCredential: mocks.ensureGatewayCredential,
  GATEWAY_TOKEN_PLACEHOLDER: "uwork-runtime-gateway-token",
}));

import { registerChatIpc } from "../chat";

const customModel = {
  model_id: "custom:m1",
  id: "m1",
  label: "我的模型",
  provider: "custom",
  protocol: "openai",
  base_url: "https://api.example.com/v1",
  upstream_model: "up-m",
  context_size: 128000,
  supports_thinking: false,
  enabled: true,
  credential_id: "cred-9",
  credential_type: "uwork_byok_credential",
};

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke<T>(channel: string, input?: unknown): Promise<T> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, input) as T);
}

function stubSession(config: Record<string, unknown>): void {
  mocks.request.mockImplementation(async (url, init) => {
    if (url === "/v1/custom-models") return response(200, { custom_models: [customModel] });
    if (url === "/agent/") return response(200, { agents: [{ agent_id: "agent-a" }] });
    if (url === "/sessions/?agent_id=agent-a") {
      return response(200, { sessions: [{ session: { id: "sess-a", config: { chat_model_config: config } } }] });
    }
    if (url === "/sessions/sess-a/messages?agent_id=agent-a") {
      return response(200, { messages: [] });
    }
    if (url === "/v1/chat/sess-a/round" && init?.method === "POST") {
      return response(200, { model_id: JSON.parse(String(init.body)).model_id });
    }
    if (url === "/chat/" && init?.method === "POST") return response(200, { reply_id: "reply-a" });
    return response(404, { detail: "not found" });
  });
}

describe("chat custom model config", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.ensureGatewayCredential.mockClear();
    registerChatIpc(() => null);
  });

  it.each([
    ["openai", "uwork_byok_credential"],
    ["anthropic", "uwork_byok_anthropic_credential"],
  ])("%s 自定义模型按凭证类型、实例与上游模型名组装配置", async (protocol, credentialType) => {
    mocks.request.mockResolvedValue(response(200, {
      custom_models: [{ ...customModel, protocol, credential_type: credentialType }],
    }));

    const result = await invoke<{ status: number; body: { config: Record<string, unknown> } }>(
      "chat:modelConfig",
      "custom:m1",
    );

    expect(result).toEqual({
      status: 200,
      body: {
        config: { type: credentialType, credential_id: "cred-9", model: "up-m", parameters: {} },
      },
    });
    expect(mocks.ensureGatewayCredential).not.toHaveBeenCalled();
  });

  it("不存在的自定义模型返回 503 且不回落平台凭证", async () => {
    mocks.request.mockResolvedValue(response(200, { custom_models: [] }));
    const result = await invoke<{ status: number }>("chat:modelConfig", "custom:none");
    expect(result.status).toBe(503);
    expect(mocks.ensureGatewayCredential).not.toHaveBeenCalled();
  });

  it("平台模型仍使用既有网关凭证配置", async () => {
    const result = await invoke<{ status: number; body: { config: Record<string, unknown> } }>(
      "chat:modelConfig",
      "platform-model",
    );
    expect(result.body.config).toEqual({
      type: "uwork_gateway_credential",
      credential_id: "cred-platform",
      model: "platform-model",
      parameters: {},
    });
  });

  it("历史按凭证实例还原 custom 模型标识", async () => {
    stubSession({ type: "uwork_byok_credential", credential_id: "cred-9", model: "up-m" });
    const result = await invoke<{ status: number; body: Record<string, unknown> }>("chat:history", {
      sessionId: "sess-a",
      agentId: "agent-a",
    });
    expect(result).toMatchObject({ status: 200, body: { model_id: "custom:m1" } });
  });

  it("平台模型历史不依赖自定义模型目录", async () => {
    stubSession({ type: "uwork_gateway_credential", credential_id: "cred-platform", model: "platform-model" });
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/custom-models") return response(404, {});
      if (url === "/agent/") return response(200, { agents: [{ agent_id: "agent-a" }] });
      if (url === "/sessions/?agent_id=agent-a") {
        return response(200, { sessions: [{
          session: { id: "sess-a", config: { chat_model_config: {
            type: "uwork_gateway_credential", credential_id: "cred-platform", model: "platform-model",
          } } },
        }] });
      }
      if (url.startsWith("/sessions/sess-a/messages")) return response(200, { messages: [] });
      return response(404, {});
    });
    const result = await invoke<{ status: number; body: Record<string, unknown> }>("chat:history", {
      sessionId: "sess-a",
      agentId: "agent-a",
    });
    expect(result).toMatchObject({ status: 200, body: { model_id: "platform-model" } });
  });

  it("自定义模型目录不可达时续轮不回落上游模型", async () => {
    stubSession({ type: "uwork_byok_credential", credential_id: "cred-9", model: "up-m" });
    const original = mocks.request.getMockImplementation();
    expect(original).toBeDefined();
    mocks.request.mockImplementation(async (url, init) => url === "/v1/custom-models"
      ? response(503, { detail: "目录不可达" })
      : original?.(url, init) ?? response(503, {}));

    const result = await invoke<{ status: number }>("chat:send", {
      sessionId: "sess-a",
      text: "继续",
    });

    expect(result.status).toBe(409);
    expect(mocks.request.mock.calls.some(([url]) => url === "/v1/chat/sess-a/round")).toBe(false);
    expect(mocks.request.mock.calls.some(([url]) => url === "/chat/")).toBe(false);
  });

  it("既有自定义模型会话续轮仍以 custom 标识开轮", async () => {
    stubSession({ type: "uwork_byok_credential", credential_id: "cred-9", model: "up-m" });
    const result = await invoke<{ status: number }>("chat:send", {
      sessionId: "sess-a",
      text: "继续",
    });
    expect(result.status).toBe(200);
    const round = mocks.request.mock.calls.find(([url]) => url === "/v1/chat/sess-a/round");
    expect(JSON.parse(String(round?.[1]?.body))).toEqual({ model_id: "custom:m1" });
  });
});
