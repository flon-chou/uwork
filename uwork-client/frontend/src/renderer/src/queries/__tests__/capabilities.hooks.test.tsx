import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../authStore";
import {
  saveUserHooks,
  useCapabilitiesHooks,
  useUserHooks,
} from "../capabilities";

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

const USER_ROW = {
  source: "user",
  plugin_id: "user",
  plugin_name: "user",
  display_name: "用户级",
  plugin_enabled: true,
  binding_enabled: true,
  binding_id: "user",
  events: [{
    event: "PostToolUse",
    count: 1,
    handlers: [{
      command: "echo hi", args: [], matcher: "Write", timeout: 600,
      async: false, enabled: true, shell: true, group: 0, handler: 0,
    }],
  }],
  skipped: [],
};

const PLUGIN_ROW = {
  source: "plugin",
  plugin_id: "aaaaaaaaaaaa",
  plugin_name: "demo",
  display_name: "演示插件",
  plugin_enabled: true,
  binding_enabled: true,
  binding_id: "plugin:aaaaaaaaaaaa:hooks.json",
  events: [{
    event: "PreToolUse",
    count: 1,
    handlers: [{
      command: "./hooks/check", args: ["--a"], matcher: null, timeout: 30,
      async: false, enabled: true, shell: false,
    }],
  }],
  skipped: [],
};

describe("hooks 统一清单与用户级写面桥接", () => {
  beforeEach(() => authStore.set({ accountId: "account-a", email: "a@example.com" }));
  afterEach(() => {
    authStore.set(null);
    vi.unstubAllGlobals();
  });

  it("统一清单解析用户级行与插件行＋handler 明细", async () => {
    vi.stubGlobal("uwork", {
      capabilities: {
        hooks: vi.fn(async () => ({
          status: 200, body: { hooks: [USER_ROW, PLUGIN_ROW], skipped: ["user:event:Foo"] },
        })),
      },
    });
    const { result } = renderHook(() => useCapabilitiesHooks(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const rows = result.current.data?.hooks ?? [];
    expect(rows[0].source).toBe("user");
    expect(rows[0].events[0].handlers[0].command).toBe("echo hi");
    expect(rows[0].events[0].handlers[0].matcher).toBe("Write");
    expect(rows[1].source).toBe("plugin");
    expect(rows[1].events[0].handlers[0].args).toEqual(["--a"]);
    expect(result.current.data?.skipped).toEqual(["user:event:Foo"]);
  });

  it("非法 handler 与缺 plugin_id 行丢弃（安全投影）", async () => {
    vi.stubGlobal("uwork", {
      capabilities: {
        hooks: vi.fn(async () => ({
          status: 200,
          body: {
            hooks: [
              { ...USER_ROW, events: [{ event: "PostToolUse", count: 1, handlers: [
                { command: 123, args: [] },
                { command: "ok", args: ["x"], timeout: 5, async: true, enabled: false },
              ] }] },
              { plugin_id: "", events: [] },
            ],
            skipped: [],
          },
        })),
      },
    });
    const { result } = renderHook(() => useCapabilitiesHooks(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const rows = result.current.data?.hooks ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0].events[0].handlers).toHaveLength(1);
    expect(rows[0].events[0].handlers[0].command).toBe("ok");
    expect(rows[0].events[0].handlers[0].enabled).toBe(false);
  });

  it("useUserHooks 返回配置与 state", async () => {
    vi.stubGlobal("uwork", {
      capabilities: {
        hooksUser: vi.fn(async () => ({
          status: 200, body: { hooks: { PostToolUse: [] }, state: { "PostToolUse:0:0": false } },
        })),
      },
    });
    const { result } = renderHook(() => useUserHooks(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.state).toEqual({ "PostToolUse:0:0": false });
  });

  it("saveUserHooks 成功透传，失败抛可重试原因", async () => {
    const save = vi.fn(async () => ({ status: 200, body: { hooks: {}, state: {} } }));
    vi.stubGlobal("uwork", { capabilities: { hooksUserSave: save } });
    await expect(saveUserHooks({ hooks: {}, state: {} })).resolves.toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);

    vi.stubGlobal("uwork", {
      capabilities: {
        hooksUserSave: vi.fn(async () => ({
          status: 422, body: { detail: { code: "USER_HOOKS_CONFIG_INVALID", message: "配置非法" } },
        })),
      },
    });
    await expect(saveUserHooks({ hooks: {}, state: {} })).rejects.toThrow();
  });

  it("useUserHooks 保真保留原始位置（手改非法组/非对象项不压缩索引）", async () => {
    vi.stubGlobal("uwork", {
      capabilities: {
        hooksUser: vi.fn(async () => ({
          status: 200,
          body: {
            hooks: { PreToolUse: [
              "invalid-group",
              { matcher: "Write", hooks: [null, { type: "command", command: "echo hi" }] },
            ] },
            state: {},
          },
        })),
      },
    });
    const { result } = renderHook(() => useUserHooks(), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const groups = result.current.data?.hooks.PreToolUse ?? [];
    expect(groups).toHaveLength(2);
    expect(groups[1].hooks).toHaveLength(2);
    expect(groups[1].hooks[1].command).toBe("echo hi");
  });
});