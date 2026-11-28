import type { QueryClient } from "@tanstack/react-query";
import { authStore } from "../authStore";
import { queryScope } from "./keys";

export { accountKey, deviceKey, publicKey, queryScope } from "./keys";

export async function removeAccountQueries(
  client: QueryClient,
  accountId?: string | null,
): Promise<void> {
  const matches = (query: {queryKey: readonly unknown[]}) =>
    queryScope(query.queryKey) === "account"
    && (accountId === undefined || query.queryKey[1] === accountId);
  await client.cancelQueries({predicate: matches});
  client.removeQueries({predicate: matches});
}

export function installQueryLifecycle(client: QueryClient): () => void {
  let previous = authStore.get()?.accountId ?? null;
  return authStore.subscribe(() => {
    const current = authStore.get()?.accountId ?? null;
    if (current === previous) return;
    const previousAccount = previous;
    previous = current;
    void removeAccountQueries(client, previousAccount);
  });
}
