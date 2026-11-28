import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  kernelTicketJson: vi.fn(async () => ({ status: 200, body: {} })),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer-token",
  authedJsonDirect: vi.fn(),
  kernelTicketJson: mocks.kernelTicketJson,
}));

import { registerCapabilitiesIpc } from "../capabilities";

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

describe("capabilities:setEnabled", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.kernelTicketJson.mockClear();
    registerCapabilitiesIpc();
  });

  it.each([[true, "enable"], [false, "disable"]])("启用态 %s 调用内核 %s 并透传云端令牌", async (enabled, action) => {
    const result = await invoke("capabilities:setEnabled", "cap-1", enabled);
    expect(result).toEqual({ status: 200, body: {} });
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      `/v1/capabilities/cap-1/${action}`,
      {},
      { "x-uwork-cloud-token": "bearer-token" },
    );
  });
});
