import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";
import type { AuthCallResult } from "../api";

export function useCapabilityMarket(kind: string) {
  return useQuery({ queryKey: publicKey("capability-market", kind), queryFn: async (): Promise<AuthCallResult> => {
    const result = await window.uwork.capabilities.market(kind);
    if (result.status !== 200) throw new Error("能力市场读取失败");
    return result;
  } });
}

export function useInstalledCapabilities() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "capabilities-installed"), queryFn: async (): Promise<AuthCallResult> => {
    const result = await window.uwork.capabilities.installed();
    if (result.status !== 200) throw new Error("本地能力清单读取失败");
    return result;
  } });
}
