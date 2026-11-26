import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";

export function useKnowledgeBases() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "knowledge-bases"), queryFn: () => window.uwork.kb?.list() });
}

export function useKbDocs(kbId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({ queryKey: accountKey(accountId, "kb-docs", kbId), queryFn: () => window.uwork.kb?.docs(kbId as string), enabled: kbId !== null });
}
