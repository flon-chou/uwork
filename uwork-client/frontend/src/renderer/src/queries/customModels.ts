import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import type { ByokProvider, CustomModelRow } from "../api";
import { accountKey } from "./keys";

export function useCustomModels() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "custom-models"),
    queryFn: async (): Promise<CustomModelRow[]> => {
      const result = await window.uwork.customModels.list();
      if (result.status !== 200 || !Array.isArray(result.body.custom_models)) {
        throw new Error("自定义模型目录暂不可达");
      }
      return result.body.custom_models;
    },
  });
}

export function useByokProviders(enabled = true) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "byok-providers"),
    queryFn: async (): Promise<ByokProvider[]> => {
      const result = await window.uwork.customModels.providers();
      if (result.status !== 200 || !Array.isArray(result.body.providers)) {
        throw new Error("供应商预设读取失败");
      }
      return result.body.providers;
    },
    enabled,
    staleTime: 60_000,
    retry: 2,
    refetchOnMount: "always",
  });
}
