export type QueryScope = "account" | "device" | "public";

export const accountKey = (accountId: string | null, resource: string, ...parts: unknown[]) =>
  ["account", accountId, resource, ...parts] as const;
export const deviceKey = (resource: string, ...parts: unknown[]) => ["device", resource, ...parts] as const;
export const publicKey = (resource: string, ...parts: unknown[]) => ["public", resource, ...parts] as const;

export function queryScope(key: readonly unknown[]): QueryScope | null {
  return key[0] === "account" || key[0] === "device" || key[0] === "public" ? key[0] : null;
}
