import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";
import type { AuthCallResult } from "../api";

export function useCapabilityMarket(kind: string) {
  return useQuery({ queryKey: publicKey("capability-market", kind), queryFn: () => window.uwork.capabilities.market(kind) });
}

export function useInstalledCapabilities() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "capabilities-installed"), queryFn: (): Promise<AuthCallResult> =>
    window.uwork.capabilities.installed() });
}
