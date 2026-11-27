import type { QueryClient } from "@tanstack/react-query";
import { authStore } from "../authStore";
import { queryScope } from "./keys";

export { accountKey, deviceKey, publicKey, queryScope } from "./keys";

export async function removeAccountQueries(client: QueryClient): Promise<void> {
  await client.cancelQueries({ predicate: (query) => queryScope(query.queryKey) === "account" });
  client.removeQueries({ predicate: (query) => queryScope(query.queryKey) === "account" });
}

export function installQueryLifecycle(client: QueryClient): () => void {
  let previous = authStore.get()?.accountId ?? null;
  return authStore.subscribe(() => {
    const current = authStore.get()?.accountId ?? null;
    if (current === previous) return;
    previous = current;
    void removeAccountQueries(client);
  });
}
