import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
  accountId: "qz4m2xk7ab3c" as string | null,
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
  },
}));

vi.mock("../auth", () => ({
  activeAccountId: () => mocks.accountId,
  supervisor: {
    request: mocks.request,
    ticket: (accountId: string) => `ticket-${accountId}`,
  },
}));

import { registerPersonalPreferenceIpc } from "../personal-preference";

function response(status: number, body: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function requestHeaders(callIndex = 0): Headers {
  const init = mocks.request.mock.calls[callIndex]?.[1];
  return new Headers(init?.headers as HeadersInit);
}

describe("personal preference IPC bridge", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.accountId = "qz4m2xk7ab3c";
    mocks.request.mockImplementation(async () =>
      response(200, { enabled: true, content: "", max_chars: 2000, updated_at: null }),
    );
    registerPersonalPreferenceIpc();
  });

  it("读取走内核 GET 并携带活跃账号票据，透传状态与视图", async () => {
    mocks.request.mockResolvedValueOnce(
      response(200, { enabled: false, content: "简洁回答", max_chars: 2000, updated_at: "2026-12-26T10:00:00Z" }),
    );
    const result = await invoke("personalPreference:get");

    expect(result).toEqual({
      status: 200,
      body: { enabled: false, content: "简洁回答", max_chars: 2000, updated_at: "2026-12-26T10:00:00Z" },
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [path, init] = mocks.request.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/personal-preference");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(requestHeaders().get("x-uwork-kernel-ticket")).toBe("ticket-qz4m2xk7ab3c");
  });

  it("保存走内核 PUT（非 POST）并转发 enabled 与 content", async () => {
    mocks.request.mockResolvedValueOnce(
      response(200, { enabled: false, content: "新的偏好", max_chars: 2000, updated_at: "2026-12-26T10:05:00Z" }),
    );
    const result = await invoke("personalPreference:save", { enabled: false, content: "新的偏好" });

    expect(result).toEqual({
      status: 200,
      body: { enabled: false, content: "新的偏好", max_chars: 2000, updated_at: "2026-12-26T10:05:00Z" },
    });
    expect(mocks.request).toHaveBeenCalledTimes(1);
    const [path, init] = mocks.request.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/personal-preference");
    expect(init.method).toBe("PUT");
    expect(init.body).toBe(JSON.stringify({ enabled: false, content: "新的偏好" }));
    expect(requestHeaders().get("x-uwork-kernel-ticket")).toBe("ticket-qz4m2xk7ab3c");
  });

  it("无活跃账号时返回 401 且不请求内核", async () => {
    mocks.accountId = null;
    await expect(invoke("personalPreference:get")).resolves.toEqual({
      status: 401,
      body: { detail: "未登录" },
    });
    await expect(invoke("personalPreference:save", { enabled: true, content: "x" })).resolves.toEqual({
      status: 401,
      body: { detail: "未登录" },
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("内核不可达时返回 503", async () => {
    mocks.request.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(invoke("personalPreference:get")).resolves.toEqual({
      status: 503,
      body: { detail: "内核未启动或不可达" },
    });
    mocks.request.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(invoke("personalPreference:save", { enabled: true, content: "x" })).resolves.toEqual({
      status: 503,
      body: { detail: "内核未启动或不可达" },
    });
  });

  it("内核错误状态与错误体原样透传", async () => {
    const cases = [
      [422, { detail: { code: "PERSONAL_PREFERENCE_INVALID", message: "内容超过上限" } }],
      [500, { detail: { code: "PERSONAL_PREFERENCE_CORRUPT", message: "文件损坏" } }],
      [503, { detail: { code: "PERSONAL_PREFERENCE_WRITE_FAILED", message: "写入失败" } }],
    ] as const;
    for (const [status, body] of cases) {
      mocks.request.mockResolvedValueOnce(response(status, body));
    }
    await expect(invoke("personalPreference:save", { enabled: true, content: "超长" })).resolves.toEqual({
      status: 422,
      body: cases[0][1],
    });
    await expect(invoke("personalPreference:get")).resolves.toEqual({ status: 500, body: cases[1][1] });
    await expect(invoke("personalPreference:save", { enabled: true, content: "x" })).resolves.toEqual({
      status: 503,
      body: cases[2][1],
    });
  });

  it("切换账号使用对应票据且不缓存正文", async () => {
    mocks.request.mockResolvedValueOnce(response(200, { enabled: true, content: "账号 A", max_chars: 2000, updated_at: null }));
    await expect(invoke("personalPreference:get")).resolves.toEqual({
      status: 200,
      body: { enabled: true, content: "账号 A", max_chars: 2000, updated_at: null },
    });
    mocks.accountId = "t35mr2rnnqxc";
    mocks.request.mockResolvedValueOnce(response(200, { enabled: true, content: "账号 B", max_chars: 2000, updated_at: null }));
    await expect(invoke("personalPreference:get")).resolves.toEqual({
      status: 200,
      body: { enabled: true, content: "账号 B", max_chars: 2000, updated_at: null },
    });
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(requestHeaders(0).get("x-uwork-kernel-ticket")).toBe("ticket-qz4m2xk7ab3c");
    expect(requestHeaders(1).get("x-uwork-kernel-ticket")).toBe("ticket-t35mr2rnnqxc");
  });
});
