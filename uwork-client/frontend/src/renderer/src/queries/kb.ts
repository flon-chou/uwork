import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";
import type { KbDocsResult, KbListResult } from "../api";

export function useKnowledgeBases() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "knowledge-bases"), queryFn: async () => {
    const result = await window.uwork.kb?.list();
    if (result === undefined) throw new Error("知识库通道不可用");
    if (result.status !== 200) throw new Error("知识库读取失败");
    return result.body as unknown as KbListResult;
  } });
}

export function useKbDocs(kbId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "kb-docs", kbId), queryFn: async () => {
    const result = await window.uwork.kb?.docs(kbId as string);
    if (result === undefined) throw new Error("知识库通道不可用");
    if (result.status !== 200) throw new Error("文档清单读取失败");
    return result.body as unknown as KbDocsResult;
  }, enabled: kbId !== null });
}
