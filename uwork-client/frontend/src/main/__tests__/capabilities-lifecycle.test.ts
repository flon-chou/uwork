import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  kernelTicketJson: vi.fn(
    async (
      _path: string,
      _body?: unknown,
      _headers?: Record<string, string>,
    ): Promise<{ status: number; body: Record<string, unknown> }> => ({
      status: 200, body: {},
    }),
  ),
  refreshManagedBinForAccount: vi.fn(async () => undefined),
}));

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer-token",
  authedJsonDirect: vi.fn(),
  kernelTicketJson: mocks.kernelTicketJson,
}));
vi.mock("../managed-bin", () => ({
  refreshManagedBinForAccount: mocks.refreshManagedBinForAccount,
}));

import { registerCapabilitiesIpc } from "../capabilities";

async function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return await Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

describe("capabilities 生命周期 IPC", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.kernelTicketJson.mockClear();
    mocks.kernelTicketJson.mockResolvedValue({ status: 200, body: {} });
    mocks.refreshManagedBinForAccount.mockClear();
    registerCapabilitiesIpc();
  });

  it("orphans 合并 device/account 两域并附 scope", async () => {
    mocks.kernelTicketJson.mockImplementation(async (path: string) => {
      if (path.includes("scope=device")) {
        return { status: 200, body: { orphans: [{ capability_id: "d1", kind: "skill" }] } };
      }
      return { status: 200, body: { orphans: [{ capability_id: "a1", kind: "connector" }] } };
    });
    const result = await invoke("capabilities:orphans");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      orphans: [
        { capability_id: "d1", kind: "skill", scope: "device" },
        { capability_id: "a1", kind: "connector", scope: "account" },
      ],
    });
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith("/v1/capabilities/orphans?scope=device");
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith("/v1/capabilities/orphans?scope=account");
  });

  it("cleanupOrphans 校验入参并转发 confirmed/scope", async () => {
    const bad = await invoke("capabilities:cleanupOrphans", { capability_ids: [] });
    expect(bad.status).toBe(422);
    const ok = await invoke("capabilities:cleanupOrphans", {
      capability_ids: ["c1", ""], confirmed: true, scope: "account",
    });
    expect(ok).toEqual({ status: 200, body: {} });
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      "/v1/capabilities/cleanup-orphans",
      { capability_ids: ["c1"], confirmed: true, scope: "account" },
    );
  });

  it("rollback 调内核并刷新 managed-bin", async () => {
    const result = await invoke("capabilities:rollback", "cap/1", "1.0.0");
    expect(result).toEqual({ status: 200, body: {} });
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith(
      "/v1/capabilities/cap%2F1/rollback", { version: "1.0.0" },
    );
    expect(mocks.refreshManagedBinForAccount).toHaveBeenCalledWith("account-a");
    const invalid = await invoke("capabilities:rollback", "", "1.0.0");
    expect(invalid.status).toBe(422);
  });
});
