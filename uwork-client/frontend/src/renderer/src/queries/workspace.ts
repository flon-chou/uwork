import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "./keys";
import { describeError } from "../copy/errors";
import {
  detailOf,
  type AuthCallResult,
  type MemoryCategory,
  type MemoryCreatePayload,
  type MemoryEntryDetail,
  type MemoryEntryView,
  type MemoryMutationResult,
  type MemorySavePayload,
  type SpaceRowView,
} from "../api";
import { parseArchivedSpaces, parseFolders, parseSpaces } from "../workspaceSpaces";

async function bodyOf(result: AuthCallResult): Promise<Record<string, unknown>> {
  if (result.status !== 200) throw new Error(detailOf(result));
  return result.body;
}

export function useWorkspaces(options: { enabled?: boolean } = {}) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspaces"),
    queryFn: async (): Promise<SpaceRowView[]> => {
      const result = await window.uwork.workspace.list();
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseSpaces(result);
    },
    enabled: options.enabled ?? true,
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

const MEMORY_CATEGORIES: MemoryCategory[] = ["personal", "procedure", "wiki", "daily"];

function isMemoryCategory(value: unknown): value is MemoryCategory {
  return typeof value === "string" && (MEMORY_CATEGORIES as string[]).includes(value);
}

function parseMemoryEntries(body: Record<string, unknown>): MemoryEntryView[] {
  if (!Array.isArray(body.memories)) return [];
  return body.memories
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row): MemoryEntryView => ({
      id: String(row.id ?? ""),
      category: isMemoryCategory(row.category) ? row.category : "personal",
      title: String(row.title ?? ""),
      description: typeof row.description === "string" ? row.description : "",
      date: typeof row.date === "string" && row.date !== "" ? row.date : null,
      updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
    }))
    .filter((row) => row.id !== "");
}

function parseMemoryDetail(
  body: Record<string, unknown>,
  fallbackId: string,
): MemoryEntryDetail {
  return {
    id: typeof body.id === "string" && body.id !== "" ? body.id : fallbackId,
    category: isMemoryCategory(body.category) ? body.category : "personal",
    title: typeof body.title === "string" ? body.title : fallbackId,
    description: typeof body.description === "string" ? body.description : "",
    date: typeof body.date === "string" && body.date !== "" ? body.date : null,
    updated_at: typeof body.updated_at === "string" ? body.updated_at : "",
    content: typeof body.content === "string" ? body.content : "",
    mtime: typeof body.mtime === "string" ? body.mtime : "",
  };
}

/** 记忆端点错误（保留 HTTP 状态供 409 冲突分支判断；消息优先后端可读 message）。 */
export class MemoryCallError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MemoryCallError";
    this.status = status;
  }
}

function memoryErrorMessage(result: AuthCallResult): string {
  const described = describeError(result);
  if (described.technicalDetail !== undefined && described.technicalDetail !== "") {
    return described.technicalDetail;
  }
  return described.message;
}

async function memoryMutationOf(result: AuthCallResult): Promise<MemoryMutationResult> {
  if (result.status !== 200) {
    throw new MemoryCallError(result.status, memoryErrorMessage(result));
  }
  return {
    ok: result.body.ok !== false,
    indexUpdated: result.body.indexUpdated === true,
    indexError: typeof result.body.indexError === "string" ? result.body.indexError : undefined,
  };
}

export function useMemories(scope: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "memories", scope),
    enabled: scope !== null,
    queryFn: async () => {
      const result = await window.uwork.workspace.memories(scope as string);
      const body = await bodyOf(result);
      return parseMemoryEntries(body);
    },
  });
}

export function useMemoryEntry(scope: string | null, entryId: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "memory-entry", scope, entryId),
    enabled: scope !== null && entryId !== null,
    queryFn: async () => {
      const result = await window.uwork.workspace.memoryEntry(scope as string, entryId as string);
      const body = await bodyOf(result);
      return parseMemoryDetail(body, entryId as string);
    },
  });
}

export function useCreateMemory(scope: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MemoryCreatePayload) =>
      memoryMutationOf(await window.uwork.workspace.createMemory(scope as string, payload)),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: accountKey(accountId, "memories", scope),
      });
    },
  });
}

export function useSaveMemory(scope: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MemorySavePayload) =>
      memoryMutationOf(await window.uwork.workspace.saveMemory(scope as string, payload)),
    onSuccess: async (_data, payload) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountKey(accountId, "memories", scope) }),
        queryClient.invalidateQueries({
          queryKey: accountKey(accountId, "memory-entry", scope, payload.id),
        }),
      ]);
    },
  });
}

export function useDeleteMemory(scope: string | null) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (entryId: string) =>
      memoryMutationOf(await window.uwork.workspace.deleteMemory(scope as string, entryId)),
    onSuccess: async (_data, entryId) => {
      queryClient.removeQueries({
        queryKey: accountKey(accountId, "memory-entry", scope, entryId),
      });
      await queryClient.invalidateQueries({
        queryKey: accountKey(accountId, "memories", scope),
      });
    },
  });
}

export function useClearMemories() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (scope: string) =>
      memoryMutationOf(await window.uwork.workspace.clearMemories(scope)),
    onSuccess: async (_data, scope) => {
      queryClient.removeQueries({
        queryKey: accountKey(accountId, "memory-entry", scope),
      });
      await queryClient.invalidateQueries({
        queryKey: accountKey(accountId, "memories", scope),
      });
    },
  });
}

export interface ArchivedSessionRow {
  session_id: string;
  space_id: string;
  archived_at: string;
  name?: string;
}

export function useArchivedSpaces(options: { enabled?: boolean } = {}) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "workspace", "archived"),
    queryFn: async () => {
      const result = await window.uwork.workspace.listArchived();
      if (result.status !== 200) throw new Error("归档空间读取失败");
      return parseArchivedSpaces(result);
    },
    enabled: options.enabled ?? true,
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
