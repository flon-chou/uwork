import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, deviceKey } from "./keys";
import type { ModelDefaultsResult, ModelsCatalogResult, PreferencesResult } from "../api";

export function useModelCatalog() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "model-catalog"),
    queryFn: async (): Promise<ModelsCatalogResult> =>
      (await window.uwork.settings.models?.()) ?? { overlay_available: false, models: [] },
  });
}

/** 账号级记忆模型与向量模型只读状态（内核 GET /v1/model-defaults；客户端不提供设置入口）。 */
export function useModelDefaults() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "model-defaults"),
    queryFn: async (): Promise<ModelDefaultsResult> => {
      if (window.uwork.modelDefaults === undefined) {
        throw new Error("模型默认配置通道不可用");
      }
      const result = await window.uwork.modelDefaults.get();
      if (result.status !== 200) {
        throw new Error("模型默认配置读取失败");
      }
      return result.body as unknown as ModelDefaultsResult;
    },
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
