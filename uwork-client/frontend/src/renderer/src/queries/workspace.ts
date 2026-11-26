import { useQueries, useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";
import { detailOf, type AuthCallResult, type SpaceRowView } from "../api";
import { parseFolders, parseSpaces } from "../workspaceSpaces";

async function bodyOf(result: AuthCallResult): Promise<Record<string, unknown>> {
  if (result.status !== 200) throw new Error(detailOf(result));
  return result.body;
}

export function useWorkspaces() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspaces"),
    queryFn: async (): Promise<SpaceRowView[]> => {
      const result = await window.uwork.workspace.list();
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseSpaces(result);
    },
  });
}

export function useWorkspaceFolders(spaceId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspace-folders", spaceId),
    queryFn: async () => {
      const result = await window.uwork.workspace.folders(spaceId as string);
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseFolders(result);
    },
  });
}

export function useWorkspaceFolderQueries(spaces: SpaceRowView[]) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQueries({ queries: spaces.map((space) => ({
    queryKey: accountKey(accountId, "workspace-folders", space.id),
    queryFn: async () => {
      const result = await window.uwork.workspace.folders(space.id);
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseFolders(result);
    },
  })) });
}

export function useMemories(spaceId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "memories", spaceId),
    queryFn: async () => {
      const result = await window.uwork.workspace.memories(spaceId as string);
      const body = await bodyOf(result);
      return Array.isArray(body.memories) ? body.memories : [];
    },
  });
}
