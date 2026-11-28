import { useQueries, useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";
import { detailOf, type AuthCallResult, type SpaceRowView } from "../api";
import { parseArchivedSpaces, parseFolders, parseSpaces } from "../workspaceSpaces";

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

export interface ArchivedSessionRow {
  session_id: string;
  space_id: string;
  archived_at: string;
  name?: string;
}

export function useArchivedSpaces() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspace", "archived"),
    queryFn: async () => {
      const result = await window.uwork.workspace.listArchived();
      if (result.status !== 200) throw new Error("归档空间读取失败");
      return parseArchivedSpaces(result);
    },
  });
}

export function useArchivedSessions() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspace", "archived-sessions"),
    queryFn: async (): Promise<ArchivedSessionRow[]> => {
      const result = await window.uwork.workspace.listArchivedSessions();
      if (result.status !== 200 || !Array.isArray(result.body.archived)) {
        throw new Error("归档任务读取失败");
      }
      return result.body.archived as ArchivedSessionRow[];
    },
  });
}
