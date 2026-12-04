/** 会话 IPC：内核产品代理、官方 SSE 代际 relay 与 renderer 安全投影。

聊天窗口重设计 Task 10（设计 §4/§5.4/§6.3）：main 只代理内核产品端点
（唯一例外＝官方 /sessions/{id}/stream SSE relay），renderer 事件与快照
一律先过安全投影（chat-event-projection/chat-snapshot），原始工具输入、
绝对路径与凭据不过 IPC。
*/

import { ipcMain, BrowserWindow } from "electron";
import { contentText, parseContentParts } from "../shared/chat-capabilities";
import { projectRoundRead } from "./chat-monitor-projection";
import { activeAccountId, supervisor } from "./auth";
import { composeSidebar } from "./chat-sidebar";
import {
  createAttachBuffer,
  createChatEnvelope,
  newStreamId,
  parseEventStream,
  type StreamEnvelope,
  type StreamEvent,
} from "./chat-stream";
import { createProjectionState, projectRendererEvent, type ProjectionState } from "./chat-event-projection";
import { projectHistoryForRenderer, projectSnapshotForRenderer } from "./chat-snapshot";
// 外链白名单实现留在附件域（Task 9 落点）；chat:openExternal 注册自本文件发出
import { openExternalUrl } from "./attachments";

export interface ChatRuntime {
  activeAccountId: () => string | null;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  ticket: (accountId: string) => string;
}

interface StreamState {
  controller: AbortController;
  streamId: string;
  sessionId: string;
  windowId: number | null;
  projection: ProjectionState;
  seq: number;
  sawReplyEnd: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 权限档值域（2026-12-01 整改轮；software-design §8.4 末尾）：与内核 UI 三档一致。 */
const PERMISSION_MODES = new Set(["default", "accept_edits", "bypass"]);

function getWindow(id: number | null | undefined): BrowserWindow | null {
  if (id === null || id === undefined) return null;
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

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const raw = await response.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { detail: raw };
  }
}

function readString(source: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    if (typeof source[key] === "string" && (source[key] as string).length > 0) {
      return source[key] as string;
    }
  }
  return undefined;
}

// —— 发送载荷校验（内核 SendCommand 同形状；main 先校验 client_message_id UUID）——

function parseSendInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== "object" || input === null) return null;
  const source = input as Record<string, unknown>;
  const clientMessageId = source.client_message_id;
  if (typeof clientMessageId !== "string" || !UUID_RE.test(clientMessageId)) return null;
  const ownerType = source.owner_type;
  if (ownerType !== "draft" && ownerType !== "session") return null;
  if (typeof source.owner_id !== "string" || source.owner_id === "") return null;
  const payload = source.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const payloadRecord = payload as Record<string, unknown>;
  if (typeof payloadRecord.text !== "string" || payloadRecord.text === "") return null;
  if (typeof payloadRecord.model_id !== "string" || payloadRecord.model_id === "") return null;
  const parts = payloadRecord.content_parts === undefined ? undefined : parseContentParts(payloadRecord.content_parts);
  if (parts === null || (parts !== undefined && (contentText(parts) !== payloadRecord.text || !payloadRecord.text.trim()))) return null;
  const permissionMode = payloadRecord.permission_mode;
  if (permissionMode !== undefined && !PERMISSION_MODES.has(permissionMode as string)) return null;
  const clean: Record<string, unknown> = {
    client_message_id: clientMessageId,
    owner_type: ownerType,
    owner_id: source.owner_id,
    payload: {
      text: payloadRecord.text,
      ...(parts === undefined ? {} : { content_parts: parts }),
      model_id: payloadRecord.model_id,
      ...(permissionMode === undefined ? {} : { permission_mode: permissionMode }),
      ...(payloadRecord.space_id === undefined ? {} : { space_id: payloadRecord.space_id }),
      ...(Array.isArray(payloadRecord.attachment_ids)
        ? { attachment_ids: payloadRecord.attachment_ids.filter((id) => typeof id === "string") }
        : {}),
    },
  };
  return clean;
}

// —— 编辑重发载荷校验（内核 edit-and-resend 同形状；Task 15 端点，独立于 send）——

function parseEditResendInput(input: unknown): Record<string, unknown> | null {
  if (typeof input !== "object" || input === null) return null;
  const source = input as Record<string, unknown>;
  const clientMessageId = source.client_message_id;
  if (typeof clientMessageId !== "string" || !UUID_RE.test(clientMessageId)) return null;
  const sessionId = readString(source, "session_id", "sessionId");
  const targetMessageId = readString(source, "target_message_id", "targetMessageId");
  if (sessionId === undefined || targetMessageId === undefined) return null;
  const payload = source.payload;
  if (typeof payload !== "object" || payload === null) return null;
  const payloadRecord = payload as Record<string, unknown>;
  if (typeof payloadRecord.text !== "string" || payloadRecord.text === "") return null;
  if (typeof payloadRecord.model_id !== "string" || payloadRecord.model_id === "") return null;
  const parts = payloadRecord.content_parts === undefined ? undefined : parseContentParts(payloadRecord.content_parts);
  if (parts === null || (parts !== undefined && (contentText(parts) !== payloadRecord.text || !payloadRecord.text.trim()))) return null;
  return {
    client_message_id: clientMessageId,
    session_id: sessionId,
    target_message_id: targetMessageId,
    payload: {
      text: payloadRecord.text,
      ...(parts === undefined ? {} : { content_parts: parts }),
      model_id: payloadRecord.model_id,
      ...(Array.isArray(payloadRecord.attachment_ids)
        ? { attachment_ids: payloadRecord.attachment_ids.filter((id) => typeof id === "string") }
        : {}),
    },
  };
}

/** 会话 IPC 装配：只代理内核产品端点＋官方 SSE relay。 */
export function registerChatIpc(
  resolveWindow: () => BrowserWindow | null,
  runtime: ChatRuntime = {
    activeAccountId,
    request: (path, init) => supervisor.request(path, init),
    ticket: (accountId) => supervisor.ticket(accountId),
  },
): void {
  const kernelFetch = createKernelFetch(runtime);

  // —— SSE 代际 relay ——

  const streams = new Map<string, StreamState>();
  const attachBuffer = createAttachBuffer({
    onOverflow: (overflow) => {
      transportFail(overflow.streamId, "attach 缓冲溢出");
    },
  });

  function emit(state: StreamState, event: StreamEvent): void {
    const win = getWindow(state.windowId) ?? resolveWindow();
    if (win === null) return;
    state.seq += 1;
    const envelope: StreamEnvelope = createChatEnvelope(state.sessionId, state.streamId, state.seq, event);
    if (attachBuffer.accept(envelope)) {
      win.webContents.send("chat:event", envelope);
    }
  }

  /** 非主动断线/溢出：丢弃代际并给 renderer 安全 TRANSPORT_ERROR（触发 snapshot 重连）。 */
  function transportFail(streamId: string, message: string): void {
    const state = streams.get(streamId);
    if (state === undefined) return;
    streams.delete(streamId);
    attachBuffer.discard(streamId);
    state.controller.abort();
    const win = getWindow(state.windowId) ?? resolveWindow();
    if (win !== null) {
      state.seq += 1;
      win.webContents.send("chat:event", createChatEnvelope(
        state.sessionId, streamId, state.seq, { type: "TRANSPORT_ERROR", message },
      ));
    }
  }

  function closeStream(streamId: string): void {
    const state = streams.get(streamId);
    if (state === undefined) return;
    streams.delete(streamId);
    attachBuffer.discard(streamId); // abort/close 丢弃旧代际
    state.controller.abort(); // 主动 abort：静默，无 TRANSPORT_ERROR
  }

  async function consumeStream(state: StreamState, body: ReadableStream<Uint8Array>): Promise<void> {
    try {
      await parseEventStream(body, {
        onEvent: (event) => {
          if (event.type === "REPLY_END") state.sawReplyEnd = true;
          if (event.type === "TRANSPORT_ERROR") {
            transportFail(state.streamId, typeof event.message === "string" ? event.message : "流事件解析失败");
            return;
          }
          for (const safe of projectRendererEvent(event, state.projection)) emit(state, safe);
        },
      });
      // 流结束：非主动断线且未见 REPLY_END → 安全 TRANSPORT_ERROR；主动 abort 静默
      if (!state.controller.signal.aborted && !state.sawReplyEnd) {
        transportFail(state.streamId, "连接中断");
      } else {
        streams.delete(state.streamId);
      }
    } catch {
      if (!state.controller.signal.aborted) transportFail(state.streamId, "连接中断");
      else streams.delete(state.streamId);
    }
  }

  ipcMain.handle("chat:open", async (_e, input: unknown) => {
    const win = resolveWindow();
    if (win === null) return { ok: false };
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const agentId = readString(source, "agent_id", "agentId");
    if (sessionId === undefined || agentId === undefined) return { ok: false };
    const after = typeof source.after === "string" || source.after === null ? source.after : null;
    // 同会话旧代际先关闭丢弃
    const previous = attachBuffer.currentOf(sessionId);
    if (previous !== null) closeStream(previous);
    const streamId = newStreamId();
    const controller = new AbortController();
    const state: StreamState = {
      controller, streamId, sessionId, windowId: win.id,
      projection: createProjectionState(), seq: 0, sawReplyEnd: false,
    };
    streams.set(streamId, state);
    attachBuffer.open(streamId, sessionId);
    const query = new URLSearchParams({ agent_id: agentId });
    if (after !== null) query.set("after", after);
    let response: Response;
    try {
      response = await kernelFetch(
        `/sessions/${encodeURIComponent(sessionId)}/stream?${query}`,
        { signal: controller.signal },
      );
    } catch {
      closeStream(streamId);
      return { ok: false };
    }
    if (!response.ok || response.body === null) {
      closeStream(streamId);
      return { ok: false };
    }
    void consumeStream(state, response.body); // 响应头后返回，正文后台消费
    return { ok: true, stream_id: streamId };
  });

  ipcMain.handle("chat:attachReady", (_e, streamId: unknown) => {
    if (typeof streamId !== "string") return { ok: false };
    const flushed = attachBuffer.attach(streamId);
    const state = streams.get(streamId);
    const win = getWindow(state?.windowId) ?? resolveWindow();
    if (win !== null) for (const envelope of flushed) win.webContents.send("chat:event", envelope);
    return { ok: true, count: flushed.length };
  });

  ipcMain.handle("chat:close", (_e, input: unknown) => {
    const source = typeof input === "object" && input !== null
      ? input as Record<string, unknown>
      : {};
    const sessionId = typeof input === "string" ? input : readString(source, "session_id", "sessionId");
    if (sessionId !== undefined) {
      const streamId = attachBuffer.currentOf(sessionId);
      if (streamId !== null) closeStream(streamId);
    }
    return { ok: true };
  });

  // —— 内核产品端点代理 ——

  const unauthorized = { status: 401, body: { detail: "未登录" } };

  ipcMain.handle("chat:send", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const payload = parseSendInput(input);
    if (payload === null) {
      return { status: 422, body: { detail: "send 载荷需含 UUID client_message_id、owner 与 payload(text/model_id)" } };
    }
    try {
      const response = await kernelFetch("/v1/chat/send", {
        method: "POST", body: JSON.stringify(payload),
      });
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, code: "CHAT_SEND_FAILED", detail: String(error), body: {} };
    }
  });

  ipcMain.handle("chat:snapshot", async (_e, sessionId: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "") {
      return { status: 422, body: { detail: "缺少 sessionId" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/snapshot`);
      const body = await readJson(response);
      if (response.status !== 200) return { status: response.status, body }; // 错误不投影不回落
      return { status: 200, body: projectSnapshotForRenderer(body) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:history", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "sessionId", "session_id");
    if (sessionId === undefined) return { status: 422, body: { detail: "缺少 sessionId" } };
    const query = new URLSearchParams();
    const before = readString(source, "before");
    if (before !== undefined) query.set("before", before);
    if (typeof source.limit === "number" && Number.isFinite(source.limit) && source.limit > 0) {
      query.set("limit", String(Math.floor(source.limit)));
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/history?${query}`,
      );
      const body = await readJson(response);
      if (response.status !== 200) return { status: response.status, body };
      return { status: 200, body: projectHistoryForRenderer(body) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:getRound", async (_e, sessionId: unknown, replyId: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "" || typeof replyId !== "string" || replyId === "") {
      return { status: 422, body: { detail: "缺少 sessionId 或 replyId" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/rounds/${encodeURIComponent(replyId)}`,
      );
      const body = await readJson(response);
      return { status: response.status, body: response.ok ? projectRoundRead(body) : { detail: "轮记录读取失败" } };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:resume", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const agentId = readString(source, "agent_id", "agentId");
    const replyId = readString(source, "reply_id", "replyId");
    if (sessionId === undefined || agentId === undefined || replyId === undefined
        || !Array.isArray(source.decisions)) {
      return { status: 422, body: { detail: "resume 载荷需含 session_id/agent_id/reply_id/decisions" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/resume`, {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId, reply_id: replyId,
          decisions: source.decisions.filter((item) => typeof item === "object" && item !== null),
        }),
      });
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:answer", async (_e, input: unknown) => {
    // AskUser 问答原子回投（2026-12-01 五轮反馈，§10.6）：载荷 agent_id/reply_id/answers
    if (runtime.activeAccountId() === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const agentId = readString(source, "agent_id", "agentId");
    const replyId = readString(source, "reply_id", "replyId");
    if (sessionId === undefined || agentId === undefined || replyId === undefined
        || !Array.isArray(source.answers)) {
      return { status: 422, body: { detail: "answer 载荷需含 session_id/agent_id/reply_id/answers" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/answer`, {
        method: "POST",
        body: JSON.stringify({
          agent_id: agentId, reply_id: replyId,
          answers: source.answers.filter((item) => typeof item === "object" && item !== null),
        }),
      });
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:interrupt", async (_e, sessionId: unknown, agentId: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    if (typeof sessionId !== "string" || sessionId === "" || typeof agentId !== "string" || agentId === "") {
      return { status: 422, body: { detail: "缺少 sessionId 或 agentId" } };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/interrupt`, {
        method: "POST", body: JSON.stringify({ agent_id: agentId }),
      });
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:reconcile", async (_e, clientMessageId: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    if (typeof clientMessageId !== "string" || clientMessageId === "") {
      return { status: 422, body: { detail: "缺少 client_message_id" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/dispatches/${encodeURIComponent(clientMessageId)}/reconcile`,
        { method: "POST" },
      );
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:pendingDispatches", async (_e, ownerType: unknown, ownerId: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    if ((ownerType !== "draft" && ownerType !== "session") || typeof ownerId !== "string" || ownerId === "") {
      return { status: 422, body: { detail: "缺少 owner_type/owner_id" } };
    }
    try {
      const response = await kernelFetch(
        `/v1/chat/owners/${ownerType}/${encodeURIComponent(ownerId)}/dispatches/pending`,
      );
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  // 编辑截断重发（Task 15 端点：POST /v1/chat/{sid}/messages/{mid}/edit-and-resend；
  // 200 DispatchRecord、409 冲突、422、502 原样透传，不投影 DispatchRecord 正文）
  ipcMain.handle("chat:editAndResend", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const payload = parseEditResendInput(input);
    if (payload === null) {
      return {
        status: 422,
        body: { detail: "editAndResend 载荷需含 UUID client_message_id、session_id、target_message_id 与 payload(text/model_id)" },
      };
    }
    try {
      const sessionId = payload.session_id as string;
      const targetMessageId = payload.target_message_id as string;
      const response = await kernelFetch(
        `/v1/chat/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(targetMessageId)}/edit-and-resend`,
        { method: "POST", body: JSON.stringify(payload) },
      );
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, code: "CHAT_EDIT_FAILED", detail: String(error), body: {} };
    }
  });

  ipcMain.handle("chat:setModel", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const modelId = readString(source, "model_id", "modelId");
    if (sessionId === undefined || modelId === undefined) {
      return { status: 422, body: { detail: "setModel 载荷需含 session_id 与 model_id（不透传凭据配置）" } };
    }
    try {
      const response = await kernelFetch(`/v1/sessions/${encodeURIComponent(sessionId)}/model`, {
        method: "PATCH", body: JSON.stringify({ model_id: modelId }),
      });
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return { status: 503, body: { detail: String(error) } };
    }
  });

  ipcMain.handle("chat:setPermissionMode", async (_e, input: unknown) => {
    if (runtime.activeAccountId() === null) return unauthorized;
    const source = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
    const sessionId = readString(source, "session_id", "sessionId");
    const mode = readString(source, "permission_mode", "permissionMode");
    if (sessionId === undefined || mode === undefined) {
      return {
        status: 422,
        body: {
          detail: {
            code: "CHAT_PERMISSION_MODE_INVALID",
            message: "setPermissionMode 载荷需含 session_id 与 permission_mode",
          },
        },
      };
    }
    try {
      const response = await kernelFetch(`/v1/chat/${encodeURIComponent(sessionId)}/permission-mode`, {
        method: "PATCH", body: JSON.stringify({ permission_mode: mode }),
      });
      // 内核已按 detail={code,message} 结构化（409 运行中/422 值域/404 不存在/502 失败），原样透传
      return { status: response.status, body: await readJson(response) };
    } catch (error) {
      return {
        status: 503,
        body: { detail: { code: "CHAT_PERMISSION_MODE_FAILED", message: String(error) } },
      };
    }
  });

  ipcMain.handle("chat:listSessions", async () => {
    try {
      const response = await kernelFetch("/v1/chat/sessions");
      const body = await readJson(response);
      if (!response.ok) throw new Error(`内核会话聚合不可用（${response.status}）`);
      const archived = Array.isArray(body.archived_session_ids) ? body.archived_session_ids : [];
      const view = composeSidebar(
        Array.isArray(body.lists_by_agent)
          ? body.lists_by_agent as Array<{ agent_id: string; items: unknown[] }>
          : [],
        Array.isArray(body.spaces) ? body.spaces as Array<Record<string, unknown>> : [],
        Array.isArray(body.bindings)
          ? body.bindings as Array<{ session_id: string; space_id: string }>
          : [],
        new Set(archived.filter((id): id is string => typeof id === "string")),
      );
      return { status: 200, ...view };
    } catch (error) {
      return { status: 503, by_session: [], spaces: [], detail: String(error) };
    }
  });

  // —— 外链白名单（自 attachments.ts 迁入 chat 域注册）——

  ipcMain.handle("chat:openExternal", (_e, url: unknown) => openExternalUrl(url));
}
