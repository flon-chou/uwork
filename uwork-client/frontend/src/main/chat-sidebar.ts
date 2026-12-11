/**
 * 侧栏两组视图聚合（US-CLI-16；软件设计 §8.6 界面分组）——纯逻辑、零 electron
 * 导入（主进程测试圈定口径），供 chat.ts 的 IPC 装配与单测共用。
 *
 * 输入＝官方会话列表（按 agent 分组）×内核空间视图（/v1/spaces）×内核会话
 * 绑定清单（/v1/sessions/bindings）；输出＝上组「按会话」（未绑自定义空间的
 * 会话，含按会话默认空间归属者）＋下组「自定义空间」（normal 空间及其会话）。
 */

/** 侧栏会话行视图（渲染层 api.ts 同形；ADR-022 消费方自持类型）。
 * delete_block_reason 为内核本地删除阻塞投影（in_flight/editing/settling/null，
 * Task 5 Phase B 聚合），透传供置灰与删除确认展示，非删除资格最终裁决。 */
export interface SidebarSessionRow {
  session_id: string;
  agent_id: string;
  name: string;
  updated_at: string;
  status: "idle" | "sending" | "running" | "awaiting_confirmation" | "failed";
  model: string;
  delete_block_reason?: string | null;
  /** 状态通道同轴字段（§8.17.4）：种子按较大修订号与推送合并。 */
  phase?: "idle" | "sending" | "running" | "failed";
  waiting?: boolean;
  status_revision?: number;
  unread_position?: string | null;
  last_terminal_state?: string | null;
  /** 已绑定的空间（含默认空间）：工作区文件面板据此定位会话工作目录；未绑定不携带。 */
  space_id?: string;
}

export interface SidebarSpaceRow {
  space_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  sessions: SidebarSessionRow[];
  /** 内核空间会话计数透传（GET /v1/chat/sessions 聚合）。 */
  session_count?: number;
}

export interface SidebarView {
  by_session: SidebarSessionRow[];
  spaces: SidebarSpaceRow[];
}

interface OfficialSessionItem {
  session_id?: unknown;
  agent_id?: unknown;
  is_running?: unknown;
  status?: unknown;
  delete_block_reason?: unknown;
  /** 内核标题投影（§8.17.5）：官方名占位期间为临时标题，落地后为官方 name。 */
  title?: unknown;
  phase?: unknown;
  waiting?: unknown;
  status_revision?: unknown;
  unread_position?: unknown;
  last_terminal_state?: unknown;
  session?: {
    id?: unknown;
    agent_id?: unknown;
    name?: unknown;
    updated_at?: unknown;
    config?: {
      name?: unknown;
      chat_model_config?: { model?: unknown };
    };
  };
}

export function composeSidebar(
  listsByAgent: Array<{ agent_id: string; items: unknown[] }>,
  spaces: Array<Record<string, unknown>>,
  bindings: Array<{ session_id: string; space_id: string }>,
  archivedSessionIds: Set<string> = new Set(),
): SidebarView {
  const rows: SidebarSessionRow[] = [];
  const boundSpaceOf = new Map(bindings.map((b) => [b.session_id, b.space_id]));
  for (const { agent_id, items } of listsByAgent) {
    for (const item of items) {
      const wrapped = item as OfficialSessionItem;
      const record = wrapped.session ?? {};
      const sessionId =
        typeof wrapped.session_id === "string"
          ? wrapped.session_id
          : typeof record.id === "string"
            ? record.id
            : null;
      if (sessionId === null) continue;
      const rowAgentId =
        typeof wrapped.agent_id === "string"
          ? wrapped.agent_id
          : typeof record.agent_id === "string"
            ? record.agent_id
            : agent_id;
      const officialName =
        typeof record.config?.name === "string"
          ? record.config.name
          : typeof record.name === "string"
            ? record.name
            : "";
      const name = typeof wrapped.title === "string" ? wrapped.title : officialName;
      const rawStatus = wrapped.status;
      const phase = wrapped.phase === "idle" || wrapped.phase === "sending"
        || wrapped.phase === "running" || wrapped.phase === "failed" ? wrapped.phase : null;
      const waiting = phase === "running" && wrapped.waiting === true;
      const status = phase !== null
        ? (waiting ? "awaiting_confirmation" : phase)
        : wrapped.is_running === true || rawStatus === "running"
          ? "running"
          : rawStatus === "awaiting_permission" || rawStatus === "awaiting_confirmation"
            ? "awaiting_confirmation"
            : rawStatus === "sending" ? "sending" : rawStatus === "failed" ? "failed" : "idle";
      rows.push({
        session_id: sessionId,
        agent_id: rowAgentId,
        name,
        updated_at: typeof record.updated_at === "string" ? record.updated_at : "",
        status,
        model: typeof record.config?.chat_model_config?.model === "string"
          ? record.config.chat_model_config.model
          : "",
        delete_block_reason: typeof wrapped.delete_block_reason === "string"
          ? wrapped.delete_block_reason
          : null,
        ...(boundSpaceOf.has(sessionId) ? { space_id: boundSpaceOf.get(sessionId) } : {}),
        ...(phase !== null ? { phase, waiting } : {}),
        ...(typeof wrapped.status_revision === "number"
          ? { status_revision: wrapped.status_revision } : {}),
        ...(typeof wrapped.unread_position === "string" || wrapped.unread_position === null
          ? { unread_position: wrapped.unread_position as string | null } : {}),
        ...(typeof wrapped.last_terminal_state === "string"
          ? { last_terminal_state: wrapped.last_terminal_state } : {}),
      });
    }
  }
  const customSpaces: SidebarSpaceRow[] = spaces
    .filter((space) => space.kind === "normal" && space.status === "active")
    .map((space) => ({
      space_id: String(space.id),
      name: String(space.name),
      icon: typeof space.icon === "string" ? space.icon : null,
      color: typeof space.color === "string" ? space.color : null,
      sessions: [] as SidebarSessionRow[],
      session_count: typeof space.session_count === "number" ? space.session_count : 0,
    }));
  const customById = new Map(customSpaces.map((space) => [space.space_id, space]));
  const bySession: SidebarSessionRow[] = [];
  for (const row of rows) {
    if (archivedSessionIds.has(row.session_id)) continue;
    const spaceId = boundSpaceOf.get(row.session_id);
    const target = spaceId !== undefined ? customById.get(spaceId) : undefined;
    if (target !== undefined) target.sessions.push(row);
    else bySession.push(row);
  }
  return { by_session: bySession, spaces: customSpaces };
}

/** 进入会话的决策输入（官方会话按新→旧；归属来自内核绑定清单）。 */
export interface EnterContext {
  sessions: string[];
  bindings: Map<string, string>;
}

export type ChatEntryPlan =
  | { action: "draft" }
  | { action: "reuse"; session_id: string };

/** 新会话与指定空空间只进草稿；既有空间会话复用且不改归属。 */
export function planChatEntry(
  options: { fresh?: boolean; spaceId?: string },
  context: EnterContext,
): ChatEntryPlan {
  const spaceId = typeof options.spaceId === "string" ? options.spaceId : "";
  if (options.fresh === true || spaceId === "") return { action: "draft" };
  const inSpace = context.sessions.find(
    (sessionId) => context.bindings.get(sessionId) === spaceId,
  );
  return inSpace === undefined ? { action: "draft" } : { action: "reuse", session_id: inSpace };
}

export interface ModelCatalogItem {
  id?: string;
  model_id?: string;
  is_available?: boolean;
}

export function resolveDefaultModel(
  catalog: ModelCatalogItem[],
  lastModelId: string | null | undefined,
  policy: { allowed: string[] | null },
): string | null {
  const available = catalog.filter((item) => item.is_available !== false);
  const allowed = policy.allowed === null ? null : new Set(policy.allowed);
  const usable = allowed === null ? available : available.filter((item) => {
    const id = item.id ?? item.model_id;
    return id !== undefined && allowed.has(id);
  });
  const idOf = (item: ModelCatalogItem) => item.id ?? item.model_id;
  if (lastModelId !== null && lastModelId !== undefined
      && usable.some((item) => idOf(item) === lastModelId)) return lastModelId;
  return usable.length === 0 ? null : idOf(usable[0]) ?? null;
}
