/**
 * 会话工作台 IPC 面（阶段 5 T-a07；US-CLI-53）：renderer → preload → main →
 * 内核官方 SSE 流（/sessions/{id}/stream）＋产品打断端点（§8.13）。
 *
 * SSE 通道：主进程持流（票据鉴权），逐事件转发渲染层（chat:event）；
 * 打断成功后追加合成终态事件（kind=interrupted）——渲染层「已打断」终态行
 * 与按钮态据此驱动。渲染层零 electron 导入（GUARDRAIL-14）。
 */

import { ipcMain, BrowserWindow } from "electron";
import { activeAccountId, supervisor } from "./auth";
import { composeSidebar, planEnter } from "./chat-sidebar";

export interface ChatEventView {
  kind: string;
  payload?: Record<string, unknown>;
}

interface StreamState {
  controller: AbortController;
  windowId: number | null;
}

const openStreams = new Map<string, StreamState>();

function getWindow(id: number | null): BrowserWindow | null {
  if (id === null) return null;
  const win: BrowserWindow | null = BrowserWindow.fromId(id) ?? null;
  return win !== null && !win.isDestroyed() ? win : null;
}

async function kernelFetch(path: string, init?: RequestInit): Promise<Response> {
  const accountId = activeAccountId();
  if (accountId === null) throw new Error("未登录");
  return supervisor.request(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      ...(init?.headers ?? {}),
    },
  });
}

/** 打开官方 SSE 流并转发（同会话重复打开＝先关旧流再开新流）。 */
async function openStream(
  win: BrowserWindow,
  sessionKey: string,
  sessionId: string,
  agentId: string,
): Promise<void> {
  closeStream(sessionKey);
  const controller = new AbortController();
  openStreams.set(sessionKey, { controller, windowId: win.id });
  try {
    const response = await kernelFetch(
      `/sessions/${encodeURIComponent(sessionId)}/stream?agent_id=${encodeURIComponent(agentId)}`,
      { signal: controller.signal },
    );
    if (response.body === null) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
        if (!line.startsWith("data:")) continue;
        const text = line.slice(5).trim();
        if (!text || text === "[DONE]") continue;
        try {
          win.webContents.send("chat:event", {
            sessionKey,
            event: JSON.parse(text),
          });
        } catch {
          // 非 JSON 事件体原样透传
          win.webContents.send("chat:event", { sessionKey, event: { kind: text } });
        }
      }
    }
  } catch {
    // 流被关闭（打断/切页）：静默结束
  } finally {
    if (openStreams.get(sessionKey)?.controller === controller) {
      openStreams.delete(sessionKey);
    }
  }
}

function closeStream(sessionKey: string): void {
  const state = openStreams.get(sessionKey);
  if (state !== undefined) {
    state.controller.abort();
    openStreams.delete(sessionKey);
  }
}

/** JSON 响应解析（透传非 JSON 体为 detail）。 */
async function readJson(response: Response): Promise<Record<string, unknown>> {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { detail: raw };
  }
}

/**
 * 进入会话（H-4 生产接线；US-CLI-53）：确保工作台助手 Agent（复用既有或创建）→
 * 按 planEnter 决策（chat-sidebar.ts）复用会话或官方 POST /sessions/ 新建 → 需要
 * 时落空间绑定（§8.13 /v1/sessions/{id}/bind；US-CLI-16 未指定空间的会话各自落
 * 一个 kind=default）。铁律：任何路径都不改变既有会话的空间归属（归属变更只走
 * migrate，US-CLI-17）——2026-11-23 审核轮复核修复。返回 sessionId/agentId 供
 * 渲染层构造参数路由。
 */
async function enterChat(options?: {
  fresh?: boolean;
  spaceId?: string;
}): Promise<{
  status: number;
  session_id?: string;
  agent_id?: string;
  created?: boolean;
  agent_created?: boolean;
  bind_status?: number;
  detail?: string;
}> {
  // Agent：官方 GET /agent/ 复用首个；无则按冒烟同形态创建默认工作台助手
  const agentsResponse = await kernelFetch("/agent/");
  const agents = (await readJson(agentsResponse)).agents;
  let agentId: string | null = null;
  if (Array.isArray(agents) && agents.length > 0) {
    const first = agents[0] as { agent_id?: unknown; id?: unknown };
    agentId = typeof first.agent_id === "string" ? first.agent_id : typeof first.id === "string" ? first.id : null;
  }
  let createdAgent = false;
  if (agentId === null) {
    const agentResponse = await kernelFetch("/agent/", {
      method: "POST",
      body: JSON.stringify({ name: "UWork 工作台助手", model: "dashscope/qwen-plus" }),
    });
    const body = await readJson(agentResponse);
    if (typeof body.agent_id === "string") {
      agentId = body.agent_id;
      createdAgent = true;
    } else {
      return { status: 502 };
    }
  }
  // 会话决策（planEnter，chat-sidebar.ts）：复用还是新建、是否落绑定——
  // 任何路径都不改变既有会话归属（归属变更只走 migrate，US-CLI-17）
  const plan =
    options?.fresh === true
      ? planEnter(
          { fresh: true, spaceId: options.spaceId },
          { sessions: [], bindings: new Map() },
        )
      : planEnter(
          { spaceId: options?.spaceId },
          { sessions: await sessionIdsOf(agentId), bindings: await sessionBindings() },
        );
  if (plan.action === "reuse") {
    const bindStatus = plan.bind === "none" ? null : await bindSession(plan.session_id);
    return {
      status: 200,
      session_id: plan.session_id,
      agent_id: agentId,
      created: false,
      ...(bindStatus === null ? {} : { bind_status: bindStatus }),
    };
  }
  const sessionResponse = await kernelFetch("/sessions/", {
    method: "POST",
    body: JSON.stringify({ agent_id: agentId, name: "工作台会话" }),
  });
  const sessionBody = await readJson(sessionResponse);
  if (sessionResponse.status !== 200 && sessionResponse.status !== 201) {
    return { status: sessionResponse.status };
  }
  const sessionId =
    typeof sessionBody.session_id === "string" ? sessionBody.session_id : null;
  if (sessionId === null) return { status: 502 };
  const bindStatus = await bindSession(
    sessionId,
    plan.bind === "space" ? options?.spaceId : undefined,
  );
  return {
    status: 200,
    session_id: sessionId,
    agent_id: agentId,
    created: true,
    ...(createdAgent ? { agent_created: true } : {}),
    bind_status: bindStatus,
  };
}

/** 官方会话 id 列表（newest first；包装项形状兼容 session_id / session.session_id / session.id）。 */
async function sessionIdsOf(agentId: string): Promise<string[]> {
  const response = await kernelFetch(
    `/sessions/?agent_id=${encodeURIComponent(agentId)}`,
  );
  const body = await readJson(response);
  const ids: string[] = [];
  if (Array.isArray(body.sessions)) {
    for (const item of body.sessions) {
      const wrapped = item as {
        session_id?: unknown;
        session?: { id?: unknown; session_id?: unknown };
      };
      const record = wrapped.session ?? {};
      const id =
        typeof wrapped.session_id === "string"
          ? wrapped.session_id
          : typeof record.session_id === "string"
            ? record.session_id
            : typeof record.id === "string"
              ? record.id
              : null;
      if (id !== null) ids.push(id);
    }
  }
  return ids;
}

/**
 * 会话→空间归属（内核 GET /v1/sessions/bindings）。失败即抛错（fail-closed）：
 * 归属清单拿不到时不能假定会话无归属，否则 bind 会把别的空间里的会话挪走。
 */
async function sessionBindings(): Promise<Map<string, string>> {
  const response = await kernelFetch("/v1/sessions/bindings");
  if (!response.ok) {
    throw new Error(`会话归属清单不可用（${response.status}）`);
  }
  const body = await readJson(response);
  const bindings = new Map<string, string>();
  if (Array.isArray(body.bindings)) {
    for (const row of body.bindings as Array<{ session_id?: unknown; space_id?: unknown }>) {
      if (typeof row.session_id === "string" && typeof row.space_id === "string") {
        bindings.set(row.session_id, row.space_id);
      }
    }
  }
  return bindings;
}

/** 落空间绑定（§8.13 bind）：省略 spaceId＝按会话默认空间；失败不阻断进入，如实带状态。 */
async function bindSession(sessionId: string, spaceId?: string): Promise<number> {
  const bindResponse = await kernelFetch(
    `/v1/sessions/${encodeURIComponent(sessionId)}/bind`,
    {
      method: "POST",
      body: JSON.stringify(spaceId === undefined ? {} : { space_id: spaceId }),
    },
  );
  return bindResponse.status;
}

export function registerChatIpc(resolveWindow: () => BrowserWindow | null): void {
  // 进入会话（登录门＋创建/复用会话；渲染层据此构造 /chat/:sessionId/:agentId）
  ipcMain.handle(
    "chat:enter",
    async (_e, options?: { fresh?: boolean; spaceId?: string }) => {
      if (activeAccountId() === null) return { status: 401, detail: "未登录" };
      try {
        return await enterChat(options);
      } catch (err) {
        return { status: 503, detail: `内核未启动或不可达: ${String(err)}` };
      }
    },
  );

  // 侧栏两组列表数据（US-CLI-16 §8.6）：官方 agent×会话列表＋内核空间/绑定聚合
  ipcMain.handle("chat:listSessions", async () => {
    if (activeAccountId() === null) {
      return { status: 401, by_session: [], spaces: [] };
    }
    try {
      const [agentsResponse, spacesResponse, bindingsResponse] = await Promise.all([
        kernelFetch("/agent/"),
        kernelFetch("/v1/spaces"),
        kernelFetch("/v1/sessions/bindings"),
      ]);
      // fail-closed：任一来源失败即整体报不可用，不把「没拿到归属」伪装成「会话都在按会话组」
      for (const [name, response] of [
        ["agent", agentsResponse],
        ["spaces", spacesResponse],
        ["bindings", bindingsResponse],
      ] as Array<[string, Response]>) {
        if (!response.ok) throw new Error(`会话列表来源不可用：${name}（${response.status}）`);
      }
      const agents = (await readJson(agentsResponse)).agents;
      const spacesBody = await readJson(spacesResponse);
      const bindingsBody = await readJson(bindingsResponse);
      const agentIds = (Array.isArray(agents) ? agents : [])
        .map((entry) => {
          const record = entry as { agent_id?: unknown; id?: unknown };
          return typeof record.agent_id === "string"
            ? record.agent_id
            : typeof record.id === "string"
              ? record.id
              : null;
        })
        .filter((id): id is string => id !== null);
      const listsByAgent = await Promise.all(
        agentIds.map(async (agentId) => {
          const response = await kernelFetch(
            `/sessions/?agent_id=${encodeURIComponent(agentId)}`,
          );
          if (!response.ok) {
            throw new Error(`会话列表不可用：agent ${agentId}（${response.status}）`);
          }
          const body = await readJson(response);
          return { agent_id: agentId, items: Array.isArray(body.sessions) ? body.sessions : [] };
        }),
      );
      return {
        status: 200,
        ...composeSidebar(
          listsByAgent,
          Array.isArray(spacesBody.spaces) ? (spacesBody.spaces as Array<Record<string, unknown>>) : [],
          Array.isArray(bindingsBody.bindings)
            ? (bindingsBody.bindings as Array<{ session_id: string; space_id: string }>)
            : [],
        ),
      };
    } catch (err) {
      return { status: 503, by_session: [], spaces: [], detail: `内核未启动或不可达: ${String(err)}` };
    }
  });

  // 打开/关闭 SSE 通道
  ipcMain.handle(
    "chat:open",
    async (_e, sessionId: string, agentId: string): Promise<{ ok: boolean }> => {
      const win = resolveWindow();
      if (win === null) return { ok: false };
      await openStream(win, sessionId, sessionId, agentId);
      return { ok: true };
    },
  );
  ipcMain.handle("chat:close", (_e, sessionId: string) => {
    closeStream(sessionId);
    return { ok: true };
  });

  // 发送一轮（官方 /chat/；返回受理态）
  ipcMain.handle(
    "chat:send",
    async (
      _e,
      sessionId: string,
      agentId: string,
      text: string,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await kernelFetch("/chat/", {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId,
          session_id: sessionId,
          input: { name: "user", role: "user", content: [{ type: "text", text }] },
        }),
      });
      const raw = await response.text();
      let body: Record<string, unknown> = {};
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { detail: raw };
        }
      }
      return { status: response.status, body };
    },
  );

  // 打断当前轮（§8.13：透传官方停止端点＋interrupted 收尾）
  ipcMain.handle(
    "chat:interrupt",
    async (
      _e,
      sessionId: string,
      agentId: string,
    ): Promise<{ status: number; body: Record<string, unknown> }> => {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/interrupt`,
        { method: "POST", body: JSON.stringify({ agent_id: agentId }) },
      );
      const raw = await response.text();
      let body: Record<string, unknown> = {};
      if (raw) {
        try {
          body = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          body = { detail: raw };
        }
      }
      // SSE「已打断」终态行：打断受理即合成终态事件（竞态由 reply_id 幂等兜底）
      if (response.status === 200) {
        const win = resolveWindow();
        win?.webContents.send("chat:event", {
          sessionKey: sessionId,
          event: {
            kind: "uwork.interrupted",
            payload: { session_id: sessionId, settled: body.settled === true },
          },
        });
      }
      return { status: response.status, body };
    },
  );
}
