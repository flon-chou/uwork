import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";

export function useExpertMarket() {
  return useQuery({ queryKey: publicKey("expert-market"), queryFn: () => window.uwork.experts.market() });
}

export function useInstalledExperts() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "experts-installed"), queryFn: () => window.uwork.experts.installed() });
}
