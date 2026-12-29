import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  kernelTicketJson: vi.fn(async () => ({
    status: 200,
    body: {
      capabilities: [{
        capability_id: "aaaaaaaaaaaa", kind: "skill", display_name: "技能甲",
        summary: "简介", icon_key: "k", version: "1.0.0", origin: "marketplace",
        selectable: true,
      }],
      commands: [
        {
          key: "demo:status", plugin: "demo", plugin_id: "pluginbbbb22", name: "status",
          description: "查看状态", argument_hint: "<范围>", allowed_tools: ["Read", "Bash(git:*)"] ,
          body: "不应下发正文",
        },
        { key: "bad key", plugin: "demo", name: "x", description: "" },
        { key: "demo:ok", plugin: "demo", name: "ok", description: "ok\u0000x" },
      ],
    },
  })),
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

import { registerCapabilitiesIpc } from "../capabilities";

describe("capabilities:references 命令目录安全投影", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.kernelTicketJson.mockClear();
    registerCapabilitiesIpc();
  });

  it("下发 commands 白名单字段，过滤非法项且不透传正文", async () => {
    const handler = mocks.handlers.get("capabilities:references");
    expect(handler).toBeDefined();
    const result = await Promise.resolve(handler!({}, {
      owner_type: "draft", owner_id: "11111111-1111-4111-8111-111111111111",
    }) as Record<string, unknown>);
    const body = result.body as { capabilities: unknown[]; commands: unknown[] };
    expect(body.capabilities).toHaveLength(1);
    expect(body.commands).toEqual([
      {
        key: "demo:status", plugin: "demo", name: "status", description: "查看状态",
        argument_hint: "<范围>", allowed_tools: ["Read", "Bash(git:*)"],
      },
      { key: "demo:ok", plugin: "demo", name: "ok", description: "ok x", argument_hint: "", allowed_tools: [] },
    ]);
    expect(JSON.stringify(body)).not.toContain("不应下发正文");
  });

  it("capabilities:hooks 转发内核 hooks 只读读面", async () => {
    const handler = mocks.handlers.get("capabilities:hooks");
    expect(handler).toBeDefined();
    const result = await Promise.resolve(handler!({}) as Record<string, unknown>);
    expect(mocks.kernelTicketJson).toHaveBeenCalledWith("/v1/capabilities/hooks");
    expect((result as { status: number }).status).toBe(200);
  });
});
