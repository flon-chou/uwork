import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, publicKey } from "./keys";

export function useExpertMarket() {
  return useQuery({ queryKey: publicKey("expert-market"), queryFn: async () => {
    const result = await window.uwork.experts.market();
    if (result.status !== 200) throw new Error("专家市场读取失败");
    return result;
  } });
}

export function useInstalledExperts() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "experts-installed"), queryFn: async () => {
    const result = await window.uwork.experts.installed();
    if (result.status !== 200) throw new Error("专家清单读取失败");
    return result;
  } });
}
