import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AuthCallResult,
  KbCreateReadiness,
  KbDocsResult,
  KbListResult,
  KbSpaceView,
  KbSupportedTypes,
  KbUpdateInput,
  SpaceKbView,
} from "../api";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";

export const KB_DOCS_POLL_INTERVAL_MS = 2000;

function hasProcessingDoc(data: KbDocsResult | undefined): boolean {
  return data?.docs.some((doc) => doc.state === "processing") ?? false;
}

export function kbDocsPollInterval(data: KbDocsResult | undefined): number | false {
  if (data?.summary_pending === true) return KB_DOCS_POLL_INTERVAL_MS;
  return hasProcessingDoc(data) ? KB_DOCS_POLL_INTERVAL_MS : false;
}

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
    refetchInterval: (query) => kbDocsPollInterval(query.state.data),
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

export function useKbSupportedTypes() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-supported-types"),
    queryFn: async (): Promise<KbSupportedTypes> => {
      const bridge = window.uwork.kb;
      if (bridge?.supportedTypes === undefined) throw new Error("读取失败");
      const result = await bridge.supportedTypes();
      if (result.status !== 200) throw new Error("读取失败");
      return result.body as unknown as KbSupportedTypes;
    },
  });
}

function useInvalidateKb(kbId: string | null) {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return async () => {
    await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "knowledge-bases") });
    if (kbId !== null) {
      await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "kb-docs", kbId) });
    }
  };
}

export function useCreateKb() {
  const invalidate = useInvalidateKb(null);
  return useMutation({
    mutationFn: async (input: { name: string }): Promise<AuthCallResult> => {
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
  const invalidate = useInvalidateKb(null);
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
  const invalidate = useInvalidateKb(null);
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

export function useImportDocs(kbId: string) {
  const invalidate = useInvalidateKb(kbId);
  return useMutation({
    mutationFn: async (input: {
      files: { filename: string; content: string }[];
    }): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.importDocs(kbId, input.files);
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useRemoveDoc(kbId: string) {
  const invalidate = useInvalidateKb(kbId);
  return useMutation({
    mutationFn: async (docId: string): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.removeDoc({ kb_id: kbId, doc_id: docId });
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useRetryDoc(kbId: string) {
  const invalidate = useInvalidateKb(kbId);
  return useMutation({
    mutationFn: async (docId: string): Promise<AuthCallResult> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        return { status: 503, body: { detail: "知识库通道不可用" } };
      }
      return bridge.retryDoc({ kb_id: kbId, doc_id: docId });
    },
    onSuccess: async (result) => {
      if (result.status === 200) await invalidate();
    },
  });
}

export function useKbDocText(kbId: string, docId: string | null, enabled: boolean) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-doc-text", kbId, docId),
    queryFn: async (): Promise<{ text: string; text_size: number }> => {
      const bridge = window.uwork.kb;
      if (bridge === undefined || docId === null) throw new Error("读取失败");
      const result = await bridge.docText({ kb_id: kbId, doc_id: docId });
      if (result.status !== 200) throw new Error("读取失败");
      const text = typeof result.body.text === "string" ? result.body.text : "";
      const textSize = typeof result.body.text_size === "number" ? result.body.text_size : 0;
      return { text, text_size: textSize };
    },
    enabled: enabled && docId !== null,
  });
}

export function useKbDocPreview(kbId: string, docId: string | null, enabled: boolean) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-doc-preview", kbId, docId),
    queryFn: async (): Promise<{ url: string; expires_at: string }> => {
      const bridge = window.uwork.kb;
      if (bridge?.previewDoc === undefined || docId === null) throw new Error("预览失败");
      return await bridge.previewDoc({ kb_id: kbId, doc_id: docId });
    },
    enabled: enabled && docId !== null,
    staleTime: 60_000,
  });
}

export function useKbSpaces(kbId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "kb-spaces", kbId),
    queryFn: async (): Promise<KbSpaceView[]> => {
      const bridge = window.uwork.kb;
      if (bridge?.listSpaces === undefined || kbId === null) throw new Error("读取失败");
      const result = await bridge.listSpaces(kbId);
      if (result.status !== 200) throw new Error("读取失败");
      const raw = result.body.spaces;
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
        .map((row) => ({ space_id: String(row.space_id ?? ""), name: String(row.name ?? "") }))
        .filter((row) => row.space_id !== "");
    },
    enabled: kbId !== null,
  });
}

export function useSpaceKbs(spaceId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "space-kbs", spaceId),
    queryFn: async (): Promise<SpaceKbView[]> => {
      if (spaceId === null) throw new Error("读取失败");
      const result = await window.uwork.workspace.listKbs(spaceId);
      if (result.status !== 200) throw new Error("读取失败");
      const raw = result.body.kbs;
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
        .map((row) => ({
          kb_id: String(row.kb_id ?? ""),
          name: String(row.name ?? ""),
          doc_count: typeof row.doc_count === "number" ? row.doc_count : 0,
        }))
        .filter((row) => row.kb_id !== "");
    },
    enabled: spaceId !== null,
  });
}

export function useBindSpaceKb(spaceId: string) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (kbId: string): Promise<AuthCallResult> =>
      window.uwork.workspace.bindKb(spaceId, kbId),
    onSuccess: async (result) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "space-kbs", spaceId) });
        await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "kb-spaces") });
      }
    },
  });
}

export function useUnbindSpaceKb(spaceId: string) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (kbId: string): Promise<AuthCallResult> =>
      window.uwork.workspace.unbindKb(spaceId, kbId),
    onSuccess: async (result) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "space-kbs", spaceId) });
        await queryClient.invalidateQueries({ queryKey: accountKey(accountId, "kb-spaces") });
      }
    },
  });
}

export function useBindKbToSpace() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { spaceId: string; kbId: string }): Promise<AuthCallResult> =>
      window.uwork.workspace.bindKb(input.spaceId, input.kbId),
    onSuccess: async (result, input) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "kb-spaces", input.kbId),
        });
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "space-kbs", input.spaceId),
        });
      }
    },
  });
}

export function useUnbindKbFromSpace() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { spaceId: string; kbId: string }): Promise<AuthCallResult> =>
      window.uwork.workspace.unbindKb(input.spaceId, input.kbId),
    onSuccess: async (result, input) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "kb-spaces", input.kbId),
        });
        await queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "space-kbs", input.spaceId),
        });
      }
    },
  });
}

export function useSessionKbs(sessionId: string | null) {
  return useQuery({
    queryKey: ["session-kbs", sessionId],
    queryFn: async (): Promise<string[]> => {
      if (sessionId === null) throw new Error("读取失败");
      const result = await window.uwork.chat.listKbs(sessionId);
      if (result.status !== 200) throw new Error("读取失败");
      const raw = result.body.kb_ids;
      return Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
    },
    enabled: sessionId !== null,
  });
}

export function useSetSessionKbs(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (kbIds: string[]): Promise<AuthCallResult> =>
      window.uwork.chat.setKbs(sessionId, kbIds),
    onSuccess: async (result) => {
      if (result.status === 200) {
        await queryClient.invalidateQueries({ queryKey: ["session-kbs", sessionId] });
      }
    },
  });
}
