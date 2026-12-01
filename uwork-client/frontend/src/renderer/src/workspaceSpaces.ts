import type { AuthCallResult, FolderRowView, SpaceRowView } from "./api";

function parseSpaceRows(
  result: AuthCallResult | undefined,
  statuses: Set<string>,
): SpaceRowView[] {
  if (result === undefined || result.status !== 200 || !Array.isArray(result.body.spaces)) {
    return [];
  }
  return result.body.spaces
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row): SpaceRowView => ({
      id: String(row.id ?? ""),
      name: String(row.name ?? ""),
      kind: row.kind === "default" ? "default" : "normal",
      status: String(row.status ?? "active"),
      default_session_id: typeof row.default_session_id === "string" ? row.default_session_id : null,
      owner_type: row.owner_type === "organization" ? "organization" : "account",
      owner_id: typeof row.owner_id === "string" ? row.owner_id : undefined,
      icon: typeof row.icon === "string" ? row.icon : null,
      color: typeof row.color === "string" ? row.color : null,
      updated_at: typeof row.updated_at === "string" ? row.updated_at : "",
      // 内核透传计数（含已归档会话，§14.6 删除确认口径）；缺字段保持 undefined 走兜底文案
      session_count: typeof row.session_count === "number" ? row.session_count : undefined,
    }))
    .filter((row) => row.id !== "" && statuses.has(row.status));
}

export function parseSpaces(result: AuthCallResult | undefined): SpaceRowView[] {
  return parseSpaceRows(result, new Set(["active"]));
}

export function parseArchivedSpaces(result: AuthCallResult | undefined): SpaceRowView[] {
  return parseSpaceRows(result, new Set(["archived"]));
}

export function parseFolders(result: AuthCallResult): FolderRowView[] {
  if (result.status !== 200 || !Array.isArray(result.body.folders)) return [];
  return result.body.folders
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row): FolderRowView => ({
      id: String(row.id ?? ""),
      real_path: String(row.real_path ?? ""),
      alias: typeof row.alias === "string" ? row.alias : null,
      mode: String(row.mode ?? "readwrite"),
      is_primary: row.is_primary === true,
      available: row.available !== false,
    }))
    .filter((row) => row.id !== "");
}
