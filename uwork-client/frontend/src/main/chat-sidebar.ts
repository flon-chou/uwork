/**
 * 侧栏两组视图聚合（US-CLI-16；软件设计 §8.6 界面分组）——纯逻辑、零 electron
 * 导入（主进程测试圈定口径），供 chat.ts 的 IPC 装配与单测共用。
 *
 * 输入＝官方会话列表（按 agent 分组）×内核空间视图（/v1/spaces）×内核会话
 * 绑定清单（/v1/sessions/bindings）；输出＝上组「按会话」（未绑自定义空间的
 * 会话，含按会话默认空间归属者）＋下组「自定义空间」（normal 空间及其会话）。
 */

/** 侧栏会话行视图（渲染层 api.ts 同形；ADR-022 消费方自持类型）。 */
export interface SidebarSessionRow {
  session_id: string;
  agent_id: string;
  name: string;
}

export interface SidebarSpaceRow {
  space_id: string;
  name: string;
  sessions: SidebarSessionRow[];
}

export interface SidebarView {
  by_session: SidebarSessionRow[];
  spaces: SidebarSpaceRow[];
}

interface OfficialSessionItem {
  session_id?: unknown;
  agent_id?: unknown;
  session?: {
    id?: unknown;
    agent_id?: unknown;
    name?: unknown;
    config?: { name?: unknown };
  };
}

export function composeSidebar(
  listsByAgent: Array<{ agent_id: string; items: unknown[] }>,
  spaces: Array<Record<string, unknown>>,
  bindings: Array<{ session_id: string; space_id: string }>,
): SidebarView {
  const rows: SidebarSessionRow[] = [];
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
      const name =
        typeof record.config?.name === "string"
          ? record.config.name
          : typeof record.name === "string"
            ? record.name
            : "";
      rows.push({ session_id: sessionId, agent_id: rowAgentId, name });
    }
  }
  const boundSpaceOf = new Map(bindings.map((b) => [b.session_id, b.space_id]));
  const customSpaces: SidebarSpaceRow[] = spaces
    .filter((space) => space.kind === "normal" && space.status === "active")
    .map((space) => ({
      space_id: String(space.id),
      name: String(space.name),
      sessions: [] as SidebarSessionRow[],
    }));
  const customById = new Map(customSpaces.map((space) => [space.space_id, space]));
  const bySession: SidebarSessionRow[] = [];
  for (const row of rows) {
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

/**
 * 进入会话的决策结果：复用哪个会话、要不要落绑定。
 * bind=none 表示不得调用绑定端点；default＝落按会话默认空间；space＝绑指定空间。
 */
export type EnterPlan =
  | { action: "reuse"; session_id: string; bind: "default" | "none" }
  | { action: "create"; bind: "default" | "space" };

/**
 * 进入会话决策（纯逻辑；chat.ts 的 IPC 装配消费）。
 *
 * 铁律：任何路径都不改变既有会话的空间归属——内核 bind 对「已属于别的空间的会话」
 * 不幂等（会新建默认空间并改绑、换执行根），归属变更只能走 migrate（US-CLI-17，
 * 带在途校验与审计）。2026-11-23 审核轮复核修复：此前实现对复用的最近会话无条件
 * 重新绑定，会把自定义空间里的会话挪走。
 *
 * - fresh：总是新建；指定空间则绑该空间，否则落按会话默认空间（US-CLI-16）。
 * - 未指定空间：复用最近会话；仅当它尚无任何归属时才落默认空间。
 * - 指定空间：复用该空间内最近的会话；该空间没有会话则新建并绑定。
 */
export function planEnter(
  options: { fresh?: boolean; spaceId?: string },
  context: EnterContext,
): EnterPlan {
  const spaceId = typeof options.spaceId === "string" ? options.spaceId : "";
  if (options.fresh === true) {
    return { action: "create", bind: spaceId !== "" ? "space" : "default" };
  }
  if (spaceId !== "") {
    const inSpace = context.sessions.find(
      (sessionId) => context.bindings.get(sessionId) === spaceId,
    );
    if (inSpace !== undefined) {
      return { action: "reuse", session_id: inSpace, bind: "none" };
    }
    return { action: "create", bind: "space" };
  }
  const newest = context.sessions[0];
  if (newest !== undefined) {
    return {
      action: "reuse",
      session_id: newest,
      bind: context.bindings.has(newest) ? "none" : "default",
    };
  }
  return { action: "create", bind: "default" };
}
