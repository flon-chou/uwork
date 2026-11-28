/** 会话 IPC：草稿、首轮建会话、历史与流；状态唯一路径。 */

import { ipcMain, BrowserWindow } from "electron";
import { activeAccountId, supervisor } from "./auth";
import { ensureGatewayCredential } from "./gateway-credential";
import { composeSidebar } from "./chat-sidebar";
import { createChatEventEnvelope, parseEventStream } from "./chat-stream";
import { DraftSessionRegistry } from "./draft-session";

interface StreamState {
  controller: AbortController;
  windowId: number | null;
}

interface ChatRuntime {
  activeAccountId: () => string | null;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  ticket: (accountId: string) => string;
}

const openStreams = new Map<string, StreamState>();
const draftSessions = new DraftSessionRegistry();
const CUSTOM_MODEL_PREFIX = "custom:";

function getWindow(id: number | null): BrowserWindow | null {
  if (id === null) return null;
  const win: BrowserWindow | null = BrowserWindow.fromId(id) ?? null;
  return win !== null && !win.isDestroyed() ? win : null;
}

function createKernelFetch(runtime: ChatRuntime) {
  return async (path: string, init?: RequestInit): Promise<Response> => {
    const accountId = runtime.activeAccountId();
    if (accountId === null) throw new Error("未登录");
    return runtime.request(path, {
      ...init,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": runtime.ticket(accountId),
        ...(init?.headers ?? {}),
      },
    });
  };
}

async function openStream(
  win: BrowserWindow,
  kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
  sessionKey: string,
  sessionId: string,
  agentId: string,
  after?: string | null,
): Promise<void> {
  closeStream(sessionKey);
  const controller = new AbortController();
  openStreams.set(sessionKey, { controller, windowId: win.id });
  try {
    const query = new URLSearchParams({ agent_id: agentId });
    if (after !== null && after !== undefined) query.set("after", after);
    const response = await kernelFetch(
      `/sessions/${encodeURIComponent(sessionId)}/stream?${query}`,
      { signal: controller.signal },
    );
    if (response.body === null) return;
    await parseEventStream(response.body, (event) => {
      win.webContents.send("chat:event", createChatEventEnvelope(sessionKey, event));
    });
  } catch {
    // 主动关闭不重复报错；非主动断线由渲染层历史刷新判定。
  } finally {
    if (openStreams.get(sessionKey)?.controller === controller) openStreams.delete(sessionKey);
  }
}

function closeStream(sessionKey: string): void {
  const state = openStreams.get(sessionKey);
  if (state !== undefined) {
    state.controller.abort();
    openStreams.delete(sessionKey);
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { detail: raw };
  }
}

const sessionQueues = new Map<string, Promise<unknown>>();
function serializeSession<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  const previous = sessionQueues.get(sessionId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(operation);
  sessionQueues.set(sessionId, next);
  return next.finally(() => {
    if (sessionQueues.get(sessionId) === next) sessionQueues.delete(sessionId);
  });
}

async function ensureAgent(kernelFetch: (path: string, init?: RequestInit) => Promise<Response>): Promise<string> {
  const listed = await kernelFetch("/agent/");
  const body = await readJson(listed);
  const agents = Array.isArray(body.agents) ? body.agents : [];
  const first = agents[0] as { agent_id?: string; id?: string } | undefined;
  const existing = first?.agent_id ?? first?.id;
  if (typeof existing === "string") return existing;
  const created = await kernelFetch("/agent/", {
    method: "POST", body: JSON.stringify({ name: "UWork 工作台助手" }),
  });
  const agent = await readJson(created);
  if (typeof agent.agent_id !== "string") throw new Error("工作台助手创建失败");
  return agent.agent_id;
}

async function bindSession(sessionId: string, spaceId: string | undefined, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>): Promise<number> {
  const response = await kernelFetch(`/v1/sessions/${encodeURIComponent(sessionId)}/bind`, {
    method: "POST", body: JSON.stringify(spaceId === undefined ? {} : { space_id: spaceId }),
  });
  return response.status;
}

function createSession(
  draftId: string,
  _spaceId: string | undefined,
  modelId: string,
  runtime: ChatRuntime,
): Promise<{ session_id: string; agent_id: string }> {
  return draftSessions.ensure(draftId, async () => {
    const config = await gatewayConfig(modelId, runtime);
    const kernelFetch = createKernelFetch(runtime);
    const agentId = await ensureAgent(kernelFetch);
    const response = await kernelFetch("/sessions/", {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId, chat_model_config: config }),
    });
    const body = await readJson(response);
    if ((response.status !== 200 && response.status !== 201)
        || typeof body.session_id !== "string") {
      throw new Error(`会话创建失败（${response.status}）`);
    }
    return { session_id: body.session_id, agent_id: agentId };
  });
}

async function ensureSession(input: {
  draftId: string; spaceId?: string; modelId: string;
}, runtime: ChatRuntime): Promise<Record<string, unknown>> {
  try {
    const created = await createSession(input.draftId, input.spaceId, input.modelId, runtime);
    const entry = draftSessions.get(input.draftId);
    if (entry !== undefined && entry.bind_status !== 200) {
      entry.bind_status = await bindSession(created.session_id, input.spaceId, createKernelFetch(runtime));
    }
    const bindStatus = entry?.bind_status ?? 503;
    if (bindStatus !== 200) {
      return {
        status: 409, code: "CHAT_BIND_FAILED", detail: `会话已创建，但工作空间绑定失败（${bindStatus}）`,
        ...created, bind_status: bindStatus, body: {},
      };
    }
    return { status: 200, ...created, bind_status: bindStatus, body: {} };
  } catch (error) {
    return { status: 503, code: "CHAT_SEND_FAILED", detail: String(error), body: {} };
  }
}

async function sessionAgentId(sessionId: string, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>): Promise<string> {
  const agents = await readJson(await kernelFetch("/agent/"));
  for (const entry of Array.isArray(agents.agents) ? agents.agents : []) {
    const agent = entry as { agent_id?: string; id?: string };
    const agentId = agent.agent_id ?? agent.id;
    if (typeof agentId !== "string") continue;
    const sessions = await readJson(await kernelFetch(
      `/sessions/?agent_id=${encodeURIComponent(agentId)}`,
    ));
    const found = (Array.isArray(sessions.sessions) ? sessions.sessions : []).some((item) => {
      const row = item as { session_id?: string; session?: { id?: string } };
      return row.session_id === sessionId || row.session?.id === sessionId;
    });
    if (found) return agentId;
  }
  throw new Error(`会话 ${sessionId} 未找到所属助手`);
}

async function sessionModelConfig(sessionId: string, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>): Promise<Record<string, unknown> | null> {
  const agentId = await sessionAgentId(sessionId, kernelFetch);
  const detail = await readJson(await kernelFetch(
    `/sessions/?agent_id=${encodeURIComponent(agentId)}`,
  ));
  const current = (Array.isArray(detail.sessions) ? detail.sessions : []).find((item) =>
    (item as { session?: { id?: string } }).session?.id === sessionId
  ) as { session?: { config?: { chat_model_config?: Record<string, unknown> } } } | undefined;
  return current?.session?.config?.chat_model_config ?? null;
}

async function customModelById(
  bareId: string,
  kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown>> {
  const listed = await readJson(await kernelFetch("/v1/custom-models"));
  const row = (Array.isArray(listed.custom_models) ? listed.custom_models : [])
    .find((item) => (item as { id?: string }).id === bareId) as Record<string, unknown> | undefined;
  if (row === undefined) throw new Error(`自定义模型不存在：${bareId}`);
  return row;
}

async function customModelByCredential(
  credentialId: unknown,
  kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown> | null> {
  if (typeof credentialId !== "string") return null;
  const listed = await readJson(await kernelFetch("/v1/custom-models"));
  return (Array.isArray(listed.custom_models) ? listed.custom_models : [])
    .find((item) => (item as { credential_id?: string }).credential_id === credentialId) as
    | Record<string, unknown>
    | undefined ?? null;
}

async function customModelConfig(
  modelId: string,
  kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown>> {
  const row = await customModelById(modelId.slice(CUSTOM_MODEL_PREFIX.length), kernelFetch);
  return {
    type: row.credential_type,
    credential_id: row.credential_id,
    model: row.upstream_model,
    parameters: {},
  };
}

async function sessionModelId(
  sessionId: string,
  kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<string | null> {
  const config = await sessionModelConfig(sessionId, kernelFetch);
  if (typeof config?.model !== "string") return null;
  const custom = await customModelByCredential(config.credential_id, kernelFetch);
  if (custom === null && typeof config.type === "string" && config.type.startsWith("uwork_byok_")) {
    throw new Error("自定义模型登记不可用，请检查设置后重试");
  }
  return custom === null ? config.model : `${CUSTOM_MODEL_PREFIX}${String(custom.id)}`;
}

async function gatewayConfig(modelId: string, runtime: ChatRuntime): Promise<Record<string, unknown>> {
  const kernelFetch = createKernelFetch(runtime);
  if (modelId.startsWith(CUSTOM_MODEL_PREFIX)) return customModelConfig(modelId, kernelFetch);
  const credentialId = await ensureGatewayCredential(
    async (url, init) => {
      const response = await kernelFetch(url, init);
      return { status: response.status, body: await readJson(response) };
    },
    process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080",
  );
  return {
    type: "uwork_gateway_credential", credential_id: credentialId,
    model: modelId, parameters: {},
  };
}

async function openRound(sessionId: string, modelId: string, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>): Promise<Record<string, unknown>> {
  const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/round`, {
    method: "POST", body: JSON.stringify({ model_id: modelId }),
  });
  const body = await readJson(response);
  if (response.status !== 200) {
    throw new Error(String(body.detail ?? body.message ?? `开轮失败（${response.status}）`));
  }
  if (body.model_id !== modelId) {
    throw new Error(`ROUND_MODEL_MISMATCH：请求 ${modelId}，实际 ${String(body.model_id)}`);
  }
  return body;
}

async function listSessions(kernelFetch: (path: string, init?: RequestInit) => Promise<Response>) {
  const [agentsResponse, spacesResponse, bindingsResponse, archivedResponse] = await Promise.all([
    kernelFetch("/agent/"), kernelFetch("/v1/spaces"), kernelFetch("/v1/sessions/bindings"),
    kernelFetch("/v1/sessions/archived"),
  ]);
  for (const [name, response] of [
    ["agent", agentsResponse], ["spaces", spacesResponse], ["bindings", bindingsResponse],
  ] as Array<[string, Response]>) {
    if (!response.ok) throw new Error(`会话列表来源不可用：${name}（${response.status}）`);
  }
  const agents = await readJson(agentsResponse);
  const spaces = await readJson(spacesResponse);
  const bindings = await readJson(bindingsResponse);
  const archived = archivedResponse.ok ? await readJson(archivedResponse) : { archived: [] };
  const archivedSessionIds = new Set(
    (Array.isArray(archived.archived) ? archived.archived : [])
      .map((item) => (item as { session_id?: string }).session_id)
      .filter((id): id is string => typeof id === "string"),
  );
  const agentIds = (Array.isArray(agents.agents) ? agents.agents : [])
    .map((entry) => {
      const row = entry as { agent_id?: string; id?: string };
      return row.agent_id ?? row.id;
    }).filter((id): id is string => typeof id === "string");
  const lists = await Promise.all(agentIds.map(async (agentId) => {
    const response = await kernelFetch(`/sessions/?agent_id=${encodeURIComponent(agentId)}`);
    if (!response.ok) throw new Error(`会话列表不可用（${response.status}）`);
    const body = await readJson(response);
    return { agent_id: agentId, items: Array.isArray(body.sessions) ? body.sessions : [] };
  }));
  return {
    status: 200,
    ...composeSidebar(
      lists,
      Array.isArray(spaces.spaces) ? spaces.spaces as Array<Record<string, unknown>> : [],
      Array.isArray(bindings.bindings) ? bindings.bindings as Array<{ session_id: string; space_id: string }> : [],
      archivedSessionIds,
    ),
  };
}

export function registerChatIpc(
  resolveWindow: () => BrowserWindow | null,
  runtime: ChatRuntime = {
    activeAccountId,
    request: (path, init) => supervisor.request(path, init),
    ticket: (accountId) => supervisor.ticket(accountId),
  },
): void {
  const kernelFetch = createKernelFetch(runtime);
  ipcMain.handle("chat:prepareDraft", async (_e, options?: { spaceId?: string; modelId?: string }) =>
    runtime.activeAccountId() === null ? { status: 401 } : { status: 200, ...options });
  ipcMain.handle("chat:ensureSession", async (_e, input: {
    draftId: string; spaceId?: string; modelId: string;
  }) => runtime.activeAccountId() === null ? { status: 401 } : ensureSession(input, runtime));
  ipcMain.handle("chat:listSessions", async () => {
    try { return await listSessions(kernelFetch); }
    catch (error) { return { status: 503, by_session: [], spaces: [], detail: String(error) }; }
  });
  ipcMain.handle("chat:open", async (_e, sessionId: string, agentId: string, after?: string | null) => {
    const win = resolveWindow();
    if (win === null) return { ok: false };
    await openStream(win, kernelFetch, sessionId, sessionId, agentId, after);
    return { ok: true };
  });
  ipcMain.handle("chat:close", (_e, sessionId: string) => {
    closeStream(sessionId); return { ok: true };
  });
  ipcMain.handle("chat:history", async (_e, input: {
    sessionId: string; agentId: string; before?: string;
  }) => {
    const query = new URLSearchParams({ agent_id: input.agentId });
    if (input.before !== undefined) query.set("before", input.before);
    const response = await kernelFetch(
      `/sessions/${encodeURIComponent(input.sessionId)}/messages?${query}`,
    );
    const body = await readJson(response);
    if (response.status === 200) {
      try {
        const modelId = await sessionModelId(input.sessionId, kernelFetch);
        if (modelId !== null) body.model_id = modelId;
      } catch {
        // 历史仍可展示；模型值未知时由界面回落可用目录。
      }
    }
    return { status: response.status, body };
  });
  ipcMain.handle("chat:send", async (_e, input: {
    sessionId?: string; draftId?: string; text: string; spaceId?: string; modelId?: string;
  }) => {
    let sessionId = input.sessionId;
    let modelId = input.modelId;
    if (sessionId === undefined) {
      if (input.draftId === undefined || modelId === undefined) {
        return { status: 422, body: { detail: "草稿发送缺少 draftId 或 modelId" } };
      }
      const ensured = await ensureSession({
        draftId: input.draftId, spaceId: input.spaceId, modelId,
      }, runtime);
      if (ensured.status !== 200 || typeof ensured.session_id !== "string") return ensured;
      sessionId = ensured.session_id;
    }
    let dispatchAttempted = false;
    try {
      return await serializeSession(sessionId, async () => {
        if (modelId === undefined) {
          modelId = await sessionModelId(sessionId as string, kernelFetch) ?? "";
        }
        await openRound(sessionId as string, modelId, kernelFetch);
        const agentId = await sessionAgentId(sessionId as string, kernelFetch);
        dispatchAttempted = true;
        const response = await kernelFetch("/chat/", {
          method: "POST",
          body: JSON.stringify({
            agent_id: agentId, session_id: sessionId,
            input: { name: "user", role: "user", content: [{ type: "text", text: input.text }] },
          }),
        });
        return {
          status: response.status,
          session_id: sessionId,
          agent_id: agentId,
          ...(input.draftId === undefined ? {} : { bind_status: draftSessions.get(input.draftId)?.bind_status }),
          body: await readJson(response),
        };
      });
    } catch (error) {
      return {
        status: 409,
        code: dispatchAttempted ? "CHAT_RESULT_UNKNOWN" : "CHAT_SEND_FAILED",
        detail: String(error),
        session_id: sessionId,
        body: {},
      };
    }
  });
  ipcMain.handle("chat:modelConfig", async (_e, modelId: string) => {
    if (runtime.activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    if (typeof modelId !== "string" || modelId.trim() === "") {
      return { status: 422, body: { detail: "模型标识不能为空" } };
    }
    try {
      return { status: 200, body: { config: await gatewayConfig(modelId, runtime) } };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });
  ipcMain.handle("chat:setModel", async (_e, input: {
    sessionId: string; config: Record<string, unknown>;
  }) => serializeSession(input.sessionId, async () => {
    const response = await kernelFetch(`/v1/sessions/${encodeURIComponent(input.sessionId)}/model`, {
      method: "PATCH", body: JSON.stringify({
        agent_id: await sessionAgentId(input.sessionId, kernelFetch), config: input.config,
      }),
    });
    return { status: response.status, body: await readJson(response) };
  }));
  ipcMain.handle("chat:interrupt", async (_e, sessionId: string, agentId: string) => {
    const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/interrupt`, {
      method: "POST", body: JSON.stringify({ agent_id: agentId }),
    });
    return { status: response.status, body: await readJson(response) };
  });
}
