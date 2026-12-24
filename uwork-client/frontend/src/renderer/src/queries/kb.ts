import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthCallResult, KbCreateReadiness, KbDocsResult, KbListResult, KbUpdateInput } from "../api";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";

export function useKnowledgeBases() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "knowledge-bases"),
    queryFn: async (): Promise<KbListResult> => {
      const result = await window.uwork.kb?.list();
      if (result === undefined) throw new Error("读取失败");
      if (result.status !== 200) throw new Error("读取失败");
      return result.body as unknown as KbListResult;
    },
  });
}

export function useKbDocs(kbId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-docs", kbId),
    queryFn: async (): Promise<KbDocsResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined || kbId === null) throw new Error("读取失败");
      const result = await bridge.docs(kbId);
      if (result.status !== 200) throw new Error("读取失败");
      return result.body as unknown as KbDocsResult;
    },
    enabled: kbId !== null,
  });
}

export function useKbCreateReadiness(enabled: boolean) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-create-readiness"),
    queryFn: async (): Promise<KbCreateReadiness> => {
      const bridge = window.uwork.kb;
      if (bridge?.createReadiness === undefined) throw new Error("通道不可用");
      return await bridge.createReadiness();
    },
    enabled,
  });
}

function useInvalidateKbList() {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return async () => {
    await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "knowledge-bases") });
  };
}

export function useCreateKb() {
  const invalidate = useInvalidateKbList();
  return useMutation({
    mutationFn: async (input: { name: string; description?: string }): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.create(input);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useUpdateKb() {
  const invalidate = useInvalidateKbList();
  return useMutation({
    mutationFn: async (input: KbUpdateInput): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.update(input);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useRemoveKb() {
  const invalidate = useInvalidateKbList();
  return useMutation({
    mutationFn: async (kbId: string): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.remove(kbId, true);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}