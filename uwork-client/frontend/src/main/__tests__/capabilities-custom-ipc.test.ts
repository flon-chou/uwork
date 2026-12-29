// 连接器手动注册 IPC（§3.12/§3.18）：capabilities:custom 暴露内核 _stage_form
// （method=form）；主进程生成 12 字符短 ID 与 env_key_refs/headers_key_refs 的
// key_ref 映射（http 请求头名归一 credential_key），零凭证值。

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  accountId: "account-a" as string | null,
  token: "bearer-token" as string | null,
  kernelTicketJson: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  dialog: { showOpenDialog: vi.fn() },
  app: { getPath: vi.fn(() => "/tmp") },
  BrowserWindow: { fromWebContents: vi.fn() },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => mocks.accountId,
  currentBearerToken: async () => mocks.token,
  authedJsonDirect: vi.fn(),
  kernelTicketJson: mocks.kernelTicketJson,
}));
vi.mock("../notifications", () => ({
  deliverBackgroundEvent: vi.fn(),
}));
vi.mock("../managed-bin", () => ({
  refreshManagedBinForAccount: vi.fn(async () => undefined),
}));

import { registerCapabilitiesIpc } from "../capabilities";

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function lastCustomCall(): {
  kind: string;
  payload: Record<string, unknown>;
  origin: string;
  confirmed: boolean;
  method: string;
} {
  const call = mocks.kernelTicketJson.mock.calls.at(-1);
  if (call === undefined) throw new Error("未调用内核 custom 端点");
  return call[1] as {
    kind: string;
    payload: Record<string, unknown>;
    origin: string;
    confirmed: boolean;
    method: string;
  };
}

describe("capabilities:custom 连接器手动注册（form）", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.accountId = "account-a";
    mocks.token = "bearer-token";
    mocks.kernelTicketJson.mockReset();
    mocks.kernelTicketJson.mockResolvedValue({
      status: 200,
      body: { capability_id: "connaaaaa222", kind: "connector", version: "1.0.0" },
    });
    registerCapabilitiesIpc();
  });

  it("stdio 表单：生成短 ID 与 env_key_refs key_ref 映射，零凭证值落载荷", async () => {
    const result = await invoke("capabilities:custom", {
      kind: "connector",
      display_name: "  文档解析  ",
      mcp_type: "stdio",
      command: " npx ",
      args: ["-y", "@demo/mcp"],
      env_keys: ["API_KEY", "BASE_URL"],
      // 非白名单字段（含假凭证值）不得进入内核载荷
      env: { API_KEY: "sk-should-not-leak" },
    });
    expect(result.status).toBe(200);
    expect(mocks.kernelTicketJson).toHaveBeenCalledTimes(1);
    const call = mocks.kernelTicketJson.mock.calls[0];
    expect(call[0]).toBe("/v1/capabilities/custom");
    expect(call[2]).toEqual({ "x-uwork-cloud-token": "bearer-token" });
    const body = lastCustomCall();
    expect(body.kind).toBe("connector");
    expect(body.origin).toBe("custom");
    expect(body.confirmed).toBe(true);
    expect(body.method).toBe("form");
    const payload = body.payload;
    expect(payload.capability_id).toMatch(/^[a-z2-7]{12}$/);
    expect(payload.display_name).toBe("文档解析");
    expect(payload.mcp_type).toBe("stdio");
    expect(payload.command).toBe("npx");
    expect(payload.args).toEqual(["-y", "@demo/mcp"]);
    const cid = payload.capability_id as string;
    expect(payload.env_key_refs).toEqual({
      API_KEY: `uwork:connector:${cid}:API_KEY`,
      BASE_URL: `uwork:connector:${cid}:BASE_URL`,
    });
    expect(JSON.stringify(call)).not.toContain("sk-should-not-leak");
  });

  it("http 表单：仅 URL，不写 env_key_refs", async () => {
    const result = await invoke("capabilities:custom", {
      kind: "connector",
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
    });
    expect(result.status).toBe(200);
    const payload = lastCustomCall().payload;
    expect(payload).toMatchObject({
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
    });
    expect(payload.capability_id).toMatch(/^[a-z2-7]{12}$/);
    expect(payload).not.toHaveProperty("env_key_refs");
    expect(payload).not.toHaveProperty("headers_key_refs");
    expect(payload).not.toHaveProperty("command");
  });

  it("http 表单：请求头凭证键生成 headers_key_refs 映射（名归一 credential_key），零凭证值", async () => {
    const result = await invoke("capabilities:custom", {
      kind: "connector",
      display_name: "远程解析",
      mcp_type: "http",
      url: "https://parse.internal/mcp",
      header_keys: ["Authorization", "X-Api-Key"],
      // 非白名单字段（含假凭证值）不得进入内核载荷
      headers: { Authorization: "Bearer sk-should-not-leak" },
    });
    expect(result.status).toBe(200);
    const call = mocks.kernelTicketJson.mock.calls[0];
    const payload = lastCustomCall().payload;
    const cid = payload.capability_id as string;
    expect(payload.headers_key_refs).toEqual({
      Authorization: `uwork:connector:${cid}:AUTHORIZATION`,
      "X-Api-Key": `uwork:connector:${cid}:X_API_KEY`,
    });
    expect(payload).not.toHaveProperty("env_key_refs");
    expect(JSON.stringify(call)).not.toContain("sk-should-not-leak");
  });

  it.each([
    ["非法 kind", { kind: "plugin", display_name: "x", mcp_type: "http", url: "https://a/mcp" }],
    ["展示名为空", { kind: "connector", display_name: "   ", mcp_type: "http", url: "https://a/mcp" }],
    ["非法传输形态", { kind: "connector", display_name: "x", mcp_type: "sse", url: "https://a/mcp" }],
    ["stdio 缺命令", { kind: "connector", display_name: "x", mcp_type: "stdio" }],
    ["stdio 凭证键非法", {
      kind: "connector", display_name: "x", mcp_type: "stdio", command: "npx", env_keys: ["api_key"],
    }],
    ["stdio 凭证键重复", {
      kind: "connector", display_name: "x", mcp_type: "stdio", command: "npx",
      env_keys: ["API_KEY", "API_KEY"],
    }],
    ["http URL 非法", { kind: "connector", display_name: "x", mcp_type: "http", url: "ftp://a/mcp" }],
    ["http 带 env_keys", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp", env_keys: ["API_KEY"],
    }],
    ["http 请求头键非数组", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
      header_keys: "Authorization",
    }],
    ["http 请求头名非法", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
      header_keys: ["bad header"],
    }],
    ["http 请求头名大小写重复", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
      header_keys: ["Authorization", "authorization"],
    }],
    ["http 请求头凭证键冲突", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
      header_keys: ["X-Api-Key", "x_api_key"],
    }],
    ["stdio 带请求头键", {
      kind: "connector", display_name: "x", mcp_type: "stdio", command: "npx",
      header_keys: ["Authorization"],
    }],
  ])("参数校验拒绝：%s", async (_label, input) => {
    const result = await invoke("capabilities:custom", input);
    expect(result.status).toBe(422);
    expect(mocks.kernelTicketJson).not.toHaveBeenCalled();
  });

  it("未登录与会话失效 401", async () => {
    mocks.accountId = null;
    expect((await invoke("capabilities:custom", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
    })).status).toBe(401);
    mocks.accountId = "account-a";
    mocks.token = null;
    expect((await invoke("capabilities:custom", {
      kind: "connector", display_name: "x", mcp_type: "http", url: "https://a/mcp",
    })).status).toBe(401);
    expect(mocks.kernelTicketJson).not.toHaveBeenCalled();
  });

  it("内核拒绝原样透传状态与错误体", async () => {
    mocks.kernelTicketJson.mockResolvedValue({
      status: 422,
      body: { detail: { code: "CAPABILITY_CUSTOM_INVALID", message: "清单拒绝" } },
    });
    const result = await invoke("capabilities:custom", {
      kind: "connector", display_name: "x", mcp_type: "stdio", command: "npx",
    });
    expect(result).toEqual({
      status: 422,
      body: { detail: { code: "CAPABILITY_CUSTOM_INVALID", message: "清单拒绝" } },
    });
  });
});
