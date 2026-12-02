import type { QueryClient } from "@tanstack/react-query";
import { authStore } from "../authStore";
import { queryScope } from "./keys";

export { accountKey, deviceKey, publicKey, queryScope } from "./keys";

/** 同步移除账号级缓存：取消信号先发、缓存立即删除，退出跳转前不残留上一账号数据。 */
export function removeAccountQueries(
  client: QueryClient,
  accountId?: string | null,
): void {
  const matches = (query: {queryKey: readonly unknown[]}) =>
    queryScope(query.queryKey) === "account"
    && (accountId === undefined || query.queryKey[1] === accountId);
  void client.cancelQueries({predicate: matches}).catch(() => undefined);
  client.removeQueries({predicate: matches});
}

export function installQueryLifecycle(client: QueryClient): () => void {
  let previous = authStore.get()?.accountId ?? null;
  return authStore.subscribe(() => {
    const current = authStore.get()?.accountId ?? null;
    if (current === previous) return;
    const previousAccount = previous;
    previous = current;
    removeAccountQueries(client, previousAccount);
  });
}
