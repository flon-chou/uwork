// 聊天窗口重设计 Task 10：chat:send 改内核单次 POST /v1/chat/send 契约。
// 断言：无 /round、无 /chat/ 直调；client_message_id 由 renderer 传入并经 main 校验。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn(),
  openExternal: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  BrowserWindow: { fromId: () => null },
  shell: { openExternal: mocks.openExternal },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
  onActiveAccountChange: () => () => {},
}));

import { registerChatIpc } from "../chat";

const CLIENT_MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function dispatchRecord(status: string): Record<string, unknown> {
  return {
    client_message_id: CLIENT_MESSAGE_ID, account_id: "account-a", owner_type: "draft",
    owner_id: "draft-a", operation: "send", status, session_id: "sess-a", agent_id: "agent-a",
    bind_status: 200, queue_item_id: "q-1", reply_id: null,
  };
}

describe("chat:send 内核单次发送代理", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    registerChatIpc(() => null);
  });

  it("校验 client_message_id 后透传内核 /v1/chat/send，不直调 /round 与 /chat/", async () => {
    mocks.request.mockResolvedValue(response(200, dispatchRecord("accepted")));
    const result = await invoke("chat:send", {
      client_message_id: CLIENT_MESSAGE_ID,
      owner_type: "draft",
      owner_id: "draft-a",
      payload: { text: "首条消息", model_id: "model-a", attachment_ids: [] },
    });

    expect(result).toMatchObject({ status: 200, body: { status: "accepted", session_id: "sess-a" } });
    const sent = mocks.request.mock.calls.find(([url]) => url === "/v1/chat/send");
    expect(sent).toBeDefined();
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({
      client_message_id: CLIENT_MESSAGE_ID,
      owner_type: "draft",
      owner_id: "draft-a",
      payload: { text: "首条消息", model_id: "model-a", attachment_ids: [] },
    });
    expect(mocks.request.mock.calls.some(([url]) => String(url).includes("/round"))).toBe(false);
    expect(mocks.request.mock.calls.some(([url]) => url === "/chat/" || String(url).startsWith("/chat"))).toBe(false);
    expect(mocks.request.mock.calls.some(([url]) => String(url).startsWith("/agent"))).toBe(false);
    expect(mocks.request.mock.calls.some(([url]) => url === "/sessions/")).toBe(false);
  });

  it("client_message_id 非 UUID 返回 422 且不触达内核", async () => {
    const result = await invoke("chat:send", {
      client_message_id: "not-a-uuid",
      owner_type: "draft",
      owner_id: "draft-a",
      payload: { text: "x", model_id: "model-a" },
    });
    expect(result.status).toBe(422);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("同 ID 同 digest 重发返回既有 dispatch 状态（幂等回放）", async () => {
    mocks.request.mockImplementation(async () => response(200, dispatchRecord("dispatching")));
    const input = {
      client_message_id: CLIENT_MESSAGE_ID, owner_type: "draft", owner_id: "draft-a",
      payload: { text: "x", model_id: "model-a" },
    };
    const first = await invoke("chat:send", input);
    const second = await invoke("chat:send", input);
    expect(first).toMatchObject({ status: 200 });
    expect(second).toMatchObject({ status: 200, body: { status: "dispatching" } });
    expect(mocks.request.mock.calls.filter(([url]) => url === "/v1/chat/send")).toHaveLength(2);
  });

  it("载荷缺 text/model_id 或 owner 非法返回 422", async () => {
    const missing = await invoke("chat:send", {
      client_message_id: CLIENT_MESSAGE_ID, owner_type: "draft", owner_id: "draft-a",
      payload: { text: "", model_id: "model-a" },
    });
    expect(missing.status).toBe(422);
    const badOwner = await invoke("chat:send", {
      client_message_id: CLIENT_MESSAGE_ID, owner_type: "space", owner_id: "x",
      payload: { text: "x", model_id: "model-a" },
    });
    expect(badOwner.status).toBe(422);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("内核不可达返回 503 且错误码 CHAT_SEND_FAILED", async () => {
    mocks.request.mockRejectedValue(new Error("ECONNREFUSED"));
    const result = await invoke("chat:send", {
      client_message_id: CLIENT_MESSAGE_ID, owner_type: "session", owner_id: "sess-a",
      payload: { text: "x", model_id: "model-a" },
    });
    expect(result).toMatchObject({ status: 503, code: "CHAT_SEND_FAILED" });
  });
});

// 外链白名单注册位自 attachments.ts 迁入 chat 域（Task 10）；
// 白名单实现（openExternalUrl）留在附件域，仅 http/https/mailto 放行。
describe("chat:openExternal 外链白名单", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.openExternal.mockReset().mockResolvedValue(undefined);
    registerChatIpc(() => null);
  });

  it("仅放行 http/https/mailto", async () => {
    await invoke("chat:openExternal", "https://example.com/doc");
    await invoke("chat:openExternal", "http://example.com/doc");
    await invoke("chat:openExternal", "mailto:support@example.com");
    await invoke("chat:openExternal", "file:///etc/passwd");
    await invoke("chat:openExternal", "javascript:alert(1)");
    expect(mocks.openExternal).toHaveBeenCalledTimes(3);
    expect(mocks.openExternal).toHaveBeenCalledWith("https://example.com/doc");
    expect(mocks.openExternal).toHaveBeenCalledWith("http://example.com/doc");
    expect(mocks.openExternal).toHaveBeenCalledWith("mailto:support@example.com");
  });
});
