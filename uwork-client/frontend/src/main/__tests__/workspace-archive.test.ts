import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/uwork-test" },
  BrowserWindow: { fromWebContents: () => null },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));

import { registerWorkspaceIpc } from "../workspace";

function response(status: number, body: Record<string, unknown> = {}): Response {
  return status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

describe("workspace archive bridge", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.request.mockImplementation(async () => response(200, {}));
    registerWorkspaceIpc();
  });

  it("归档空间列表、恢复、会话归档列表与恢复走约定内核端点", async () => {
    await invoke("workspace:listArchived");
    await invoke("workspace:restore", "sp-1");
    await invoke("workspace:listArchivedSessions");
    await invoke("workspace:archiveSession", "sess-1");
    await invoke("workspace:restoreSession", "sess-1");

    expect(mocks.request.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ["/v1/spaces?archived=true", "GET", undefined],
      ["/v1/spaces/sp-1", "PATCH", JSON.stringify({ archived: false })],
      ["/v1/sessions/archived", "GET", undefined],
      ["/v1/sessions/sess-1/archive", "POST", "{}"],
      ["/v1/sessions/sess-1/unarchive", "POST", "{}"],
    ]);
  });
});
