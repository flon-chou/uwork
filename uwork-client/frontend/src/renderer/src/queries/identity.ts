import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey, deviceKey, publicKey } from "./keys";
import type { AuthCallResult, AuthConfig } from "../api";

export function useAuthConfig() {
  return useQuery({
    queryKey: publicKey("auth-config"),
    queryFn: async (): Promise<AuthConfig> => {
      const result = await window.uwork.auth.getAuthConfig();
      if (result.status !== 200) throw new Error("登录配置加载失败");
      return result.body as unknown as AuthConfig;
    },
    staleTime: 60_000,
  });
}

export function useLastAccount() {
  return useQuery({
    queryKey: publicKey("last-account"),
    queryFn: () => window.uwork.auth.getLastAccount(),
    staleTime: Infinity,
  });
}

export function useOrgMe() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "org-me"),
    queryFn: (): Promise<AuthCallResult> => window.uwork.org.me(),
  });
}

export function useDataRoot() {
  return useQuery({
    queryKey: deviceKey("data-root"),
    queryFn: () => window.uwork.app.dataRoot(),
    staleTime: Infinity,
  });
}

export function useSidebarSessions() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "sidebar"),
    queryFn: async () => {
      const result = await window.uwork.chat.listSessions();
      if (result.status !== 200) throw new Error("会话列表暂不可用");
      return result;
    },
  });
}
