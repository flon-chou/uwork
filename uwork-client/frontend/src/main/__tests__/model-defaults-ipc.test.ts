import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  accountId: "account-a" as string | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => mocks.accountId,
  currentBearerToken: async () => "bearer",
  supervisor: {
    request: (url: string, init?: RequestInit) => mocks.request(url, init),
    ticket: (accountId: string) => `ticket:${accountId}`,
  },
}));

import { registerModelDefaultsIpc } from "../model-defaults";

function response(status: number, body: unknown): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function invoke<T>(channel: string): Promise<T> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return (await Promise.resolve(handler({}))) as T;
}

describe("model-defaults-ipc", () => {
  beforeEach(() => {
    mocks.accountId = "account-a";
    mocks.handlers.clear();
    mocks.request.mockReset();
    registerModelDefaultsIpc();
  });

  it("经票据通道读取内核 /v1/model-defaults 并转发状态与响应体", async () => {
    const body = {
      version: 2,
      memory_model: { model_id: "qwen3.8-flash" },
      embedding_model: { model_id: null },
      updated_at: null,
    };
    mocks.request.mockResolvedValue(response(200, body));
    const result = await invoke<{ status: number; body: Record<string, unknown> }>("modelDefaults:get");
    expect(result).toEqual({ status: 200, body });
    expect(mocks.request).toHaveBeenCalledWith("/v1/model-defaults", {
      headers: {
        accept: "application/json",
        authorization: "Bearer bearer",
        "x-uwork-kernel-ticket": "ticket:account-a",
      },
    });
  });

  it("未登录不请求内核直接返回 401", async () => {
    mocks.accountId = null;
    const result = await invoke<{ status: number }>("modelDefaults:get");
    expect(result.status).toBe(401);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("内核不可达返回 503，非 JSON 响应回落 detail", async () => {
    mocks.request.mockRejectedValueOnce(new Error("down"));
    expect((await invoke<{ status: number }>("modelDefaults:get")).status).toBe(503);

    mocks.request.mockResolvedValueOnce(response(502, "bad gateway html"));
    const textResult = await invoke<{ status: number; body: Record<string, unknown> }>(
      "modelDefaults:get",
    );
    expect(textResult).toEqual({ status: 502, body: { detail: "bad gateway html" } });
  });
});
