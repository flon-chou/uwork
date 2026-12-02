import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { authStore } from "../../authStore";
import { accountKey, deviceKey, installQueryLifecycle, publicKey, removeAccountQueries } from "../core";

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

afterEach(() => {
  authStore.set(null);
  client.clear();
});

describe("查询缓存生命周期", () => {
  it("登出同步移除账号级缓存，设备级与公共缓存保留", () => {
    const stop = installQueryLifecycle(client);
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    client.setQueryData(accountKey("account-a", "sidebar"), { secret: "a" });
    client.setQueryData(deviceKey("appearance"), { mode: "dark" });
    client.setQueryData(publicKey("plans"), [{ id: "plan-a" }]);
    authStore.set(null);
    // 跳转前即完成移除，不依赖下一次事件循环
    expect(client.getQueryData(accountKey("account-a", "sidebar"))).toBeUndefined();
    expect(client.getQueryData(deviceKey("appearance"))).toEqual({ mode: "dark" });
    expect(client.getQueryData(publicKey("plans"))).toEqual([{ id: "plan-a" }]);
    stop();
  });

  it("换号清除上一账号全部账号级查询", async () => {
    client.setQueryData(accountKey("account-a", "balance"), 1);
    client.setQueryData(accountKey("account-a", "sidebar"), []);
    client.setQueryData(accountKey("account-b", "balance"), 2);
    removeAccountQueries(client);
    expect(client.getQueryData(accountKey("account-a", "balance"))).toBeUndefined();
    expect(client.getQueryData(accountKey("account-a", "sidebar"))).toBeUndefined();
    expect(client.getQueryData(accountKey("account-b", "balance"))).toBeUndefined();
    expect(client.getQueryData(deviceKey("appearance"))).toBeUndefined();
  });

  it("换号只清除上一账号，不移除新账号刚建立的查询", async () => {
    authStore.set({ accountId: "account-a", email: "a@example.com" });
    client.setQueryData(accountKey("account-a", "balance"), 1);
    const stop = installQueryLifecycle(client);
    authStore.set({ accountId: "account-b", email: "b@example.com" });
    client.setQueryData(accountKey("account-b", "balance"), 2);
    expect(client.getQueryData(accountKey("account-a", "balance"))).toBeUndefined();
    expect(client.getQueryData(accountKey("account-b", "balance"))).toBe(2);
    stop();
  });
});
