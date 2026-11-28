import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import type { ByokProvider, CustomModelRow } from "../api";
import { accountKey } from "./keys";

export function useCustomModels() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "custom-models"),
    queryFn: async (): Promise<CustomModelRow[]> =>
      (await window.uwork.customModels.list()).body.custom_models,
  });
}

export function useByokProviders() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "byok-providers"),
    queryFn: async (): Promise<ByokProvider[]> =>
      (await window.uwork.customModels.providers()).body.providers,
  });
}
