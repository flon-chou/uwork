import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-test" },
  BrowserWindow: class {},
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler);
    },
  },
}));

vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));

import { registerWorkspaceIpc } from "../workspace";
import { registerKbIpc } from "../kb";

function jsonResponse(body: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function invoke(channel: string, ...args: unknown[]): Promise<{ status: number; body: Record<string, unknown> }> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return (await Promise.resolve(handler({}, ...args))) as { status: number; body: Record<string, unknown> };
}

beforeEach(() => {
  mocks.handlers.clear();
  mocks.request.mockReset().mockImplementation(async () => jsonResponse({}));
  registerWorkspaceIpc();
  registerKbIpc();
});

describe("知识库绑定/挂接主进程 IPC（US-CLI-206；§11.18.2）", () => {
  it("workspace:listKbs / bindKb / unbindKb 走空间知识库端点", async () => {
    expect(await invoke("workspace:listKbs", { space_id: "space-1" })).toEqual({
      status: 200,
      body: {},
    });
    expect(mocks.request.mock.calls[0]?.[0]).toBe("/v1/spaces/space-1/kbs");

    await invoke("workspace:bindKb", { space_id: "space-1", kb_id: "kb-1" });
    const [url, init] = mocks.request.mock.calls[1]!;
    expect(url).toBe("/v1/spaces/space-1/kbs");
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(JSON.stringify({ kb_id: "kb-1" }));

    await invoke("workspace:unbindKb", { space_id: "space-1", kb_id: "kb-1" });
    const [url2, init2] = mocks.request.mock.calls[2]!;
    expect(url2).toBe("/v1/spaces/space-1/kbs");
    expect(init2?.method).toBe("DELETE");
    expect(init2?.body).toBe(JSON.stringify({ kb_id: "kb-1" }));

    expect((await invoke("workspace:bindKb", { space_id: "", kb_id: "kb-1" })).status).toBe(422);
  });

  it("kb:listSpaces 走 /v1/kb/{id}/spaces；kb:create 只传 name、kb:update 不转发 description", async () => {
    await invoke("kb:listSpaces", { kb_id: "kb-1" });
    expect(mocks.request.mock.calls[0]?.[0]).toBe("/v1/kb/kb-1/spaces");

    await invoke("kb:create", { name: "新库", description: "手写简介" });
    const [, createInit] = mocks.request.mock.calls[1]!;
    expect(createInit?.body).toBe(JSON.stringify({ name: "新库" }));

    await invoke("kb:update", { kb_id: "kb-1", name: "新名", description: "手写简介" });
    const [url, updateInit] = mocks.request.mock.calls[2]!;
    expect(url).toBe("/v1/kb/kb-1");
    expect(updateInit?.method).toBe("PATCH");
    expect(updateInit?.body).toBe(JSON.stringify({ name: "新名" }));

    expect((await invoke("kb:listSpaces", {})).status).toBe(422);
  });
});
