import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, deviceKey } from "./keys";
import type { ModelsCatalogResult, PreferencesResult } from "../api";

export function useModelCatalog() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "model-catalog"),
    queryFn: async (): Promise<ModelsCatalogResult> =>
      (await window.uwork.settings.models?.()) ?? { overlay_available: false, models: [] },
  });
}

export function useModelPreferences() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "model-preferences"),
    queryFn: async (): Promise<PreferencesResult> => {
      if (window.uwork.settings.preferences === undefined) {
        const error = new Error("模型偏好通道不可用") as Error & { bridgeMissing?: boolean };
        error.bridgeMissing = true;
        throw error;
      }
      return window.uwork.settings.preferences();
    },
  });
}

export function useLastModel() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "last-model"),
    queryFn: async () => (await window.uwork.settings.getLastModel?.())?.model_id ?? null,
  });
}

export function useLastPermissionMode() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "last-permission-mode"),
    queryFn: async () => (await window.uwork.settings.getLastPermissionMode?.())?.permission_mode ?? null,
  });
}

export function useSidebarCollapsed() {
  return useQuery({
    queryKey: deviceKey("sidebar-collapsed"),
    queryFn: async () => (await window.uwork.settings.getSidebarCollapsed?.())?.collapsed === true,
  });
}
