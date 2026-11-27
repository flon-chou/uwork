import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  BrowserWindow: { fromId: () => null },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  kernelTicketJson: (_url: string, body?: unknown) => body,
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn().mockResolvedValue("cred-a") }));

import { registerChatIpc } from "../chat";

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function invoke(channel: string, input?: unknown): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, input) as Record<string, unknown>);
}

describe("chat:send 草稿契约", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    registerChatIpc(() => null);
    let binds = 0;
    mocks.request.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/agent/" && method === "GET") return response(200, { agents: [{ agent_id: "agent-a" }] });
      if (url === "/sessions/" && method === "POST") return response(201, { session_id: "sess-a" });
      if (url.startsWith("/sessions/?") && method === "GET") return response(200, { sessions: [{
        session: { id: "sess-a", config: { chat_model_config: { model: "model-a" } } },
      }] });
      if (url === "/v1/sessions/sess-a/bind" && method === "POST") {
        binds += 1;
        return response(binds === 1 ? 500 : 200, binds === 1 ? { detail: "bind failed" } : {});
      }
      if (url === "/v1/chat/sess-a/round" && method === "POST") return response(200, { model_id: "model-a" });
      if (url === "/chat/" && method === "POST") return response(200, { reply_id: "reply-a" });
      throw new Error(`未桩请求 ${method} ${url}`);
    });
  });

  it("绑定失败返回顶层标识，重试只补绑并发送", async () => {
    const input = { draftId: "draft-a", text: "首条消息", modelId: "model-a" };
    const first = await invoke("chat:send", input);
    expect(first).toMatchObject({
      status: 409, code: "CHAT_BIND_FAILED", session_id: "sess-a", agent_id: "agent-a", bind_status: 500,
    });
    const second = await invoke("chat:send", input);
    expect(second).toMatchObject({
      status: 200, session_id: "sess-a", agent_id: "agent-a", bind_status: 200,
      body: { reply_id: "reply-a" },
    });
    expect(mocks.request.mock.calls.filter(([url, init]) => url === "/sessions/" && init?.method === "POST")).toHaveLength(1);
    expect(mocks.request.mock.calls.filter(([url, init]) => url === "/v1/sessions/sess-a/bind" && init?.method === "POST")).toHaveLength(2);
    expect(mocks.request.mock.calls.filter(([url, init]) => url === "/chat/" && init?.method === "POST")).toHaveLength(1);
  });
});
