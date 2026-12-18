// 聊天窗口重设计 Task 10：模型切换改内核 PATCH /v1/sessions/{id}/model。
// 断言：只传 {model_id}，credential config 留在内核；renderer 不接触凭据配置
// （chat:modelConfig 已下线，setModel 旧 config 形状被拒绝）。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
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
  onActiveAccountChange: () => () => {},
}));

import { registerChatIpc } from "../chat";

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as T);
}

describe("chat custom model：内核代解析，renderer 不接触凭据", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    registerChatIpc(() => null);
  });

  it("setModel 只透传 model_id 到内核端点，请求体不含 credential config", async () => {
    mocks.request.mockResolvedValue(response(200, { status: "applied" }));
    const result = await invoke<{ status: number; body: Record<string, unknown> }>("chat:setModel", {
      sessionId: "sess-a",
      model_id: "byok:m1",
    });

    expect(result).toMatchObject({ status: 200, body: { status: "applied" } });
    const calls = mocks.request.mock.calls.filter(([url]) => url === "/v1/sessions/sess-a/model");
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0];
    expect(init?.method).toBe("PATCH");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body).toEqual({ model_id: "byok:m1" });
    expect(JSON.stringify(body)).not.toContain("credential");
    expect(JSON.stringify(body)).not.toContain("chat_model_config");
    expect(mocks.request.mock.calls.some(([u]) => String(u).startsWith("/agent"))).toBe(false);
    expect(mocks.request.mock.calls.some(([u]) => String(u).startsWith("/sessions/?"))).toBe(false);
  });

  it("模型目录与凭据解析都留在内核（main 不再调用 gatewayConfig/自定义模型目录）", async () => {
    mocks.request.mockImplementation(async (url, init) => {
      if (url === "/v1/sessions/sess-a/model" && init?.method === "PATCH") {
        return response(200, { status: "applied", model_id: "byok:m1" });
      }
      return response(404, { detail: "not found" });
    });
    const result = await invoke<{ status: number }>("chat:setModel", {
      sessionId: "sess-a", model_id: "byok:m1",
    });
    expect(result.status).toBe(200);
    // 全程只有内核 model 端点一次调用；无 /v1/custom-models、无网关凭证调用
    expect(mocks.request.mock.calls.some(([u]) => u === "/v1/custom-models")).toBe(false);
    expect(mocks.request.mock.calls).toHaveLength(1);
  });

  it("缺 model_id 或旧 config 形状返回 422（不透传凭据配置）", async () => {
    const missing = await invoke<{ status: number }>("chat:setModel", { sessionId: "sess-a" });
    expect(missing.status).toBe(422);
    const legacy = await invoke<{ status: number; body: Record<string, unknown> }>("chat:setModel", {
      sessionId: "sess-a",
      config: { type: "uwork_gateway_credential", credential_id: "cred-9", model: "up-m" },
    });
    expect(legacy.status).toBe(422);
    expect(mocks.request).not.toHaveBeenCalled();
    expect(JSON.stringify(legacy)).not.toContain("cred-9");
  });

  it("内核 model 端点失败时错误透传，不回落平台凭证", async () => {
    mocks.request.mockResolvedValue(response(502, { detail: { message: "上游不可用" } }));
    const result = await invoke<{ status: number; body: Record<string, unknown> }>("chat:setModel", {
      sessionId: "sess-a", model_id: "byok:m1",
    });
    expect(result.status).toBe(502);
    expect(JSON.stringify(result)).not.toContain("uwork_gateway_credential");
  });
});
