/** renderer 传输合成流（聊天窗口重设计 Task 11；设计 §6.1/§6.4）。

ipcSseFetch 产出官方 XRequest 可用的自定义 fetch：不另开 SSE——
1. 解析 XRequest 组装好的发送载荷，调内核 send（chat:send IPC）；
2. unknown 直接抛错不重试（XRequest 未配置 retryInterval，错误直达 onError）；
3. 草稿首返 session_id/agent_id 调 attachSession（唯一持久 relay，已有会话不重复 open）；
4. 经 onEvent 入站等待匹配 reply 的 REPLY_END / CUSTOM:chat_admission_rejected
   （TRANSPORT_ERROR 解除等待），向 XRequest 合成单帧 REQUEST_COMPLETE SSE 并关闭响应；
5. AbortSignal（XRequest.abort() 触发）取消等待并关当前请求，relay 生命周期归 useActiveChat。
*/

import type { StreamEnvelope } from "../../../../shared/chat-events";
import type { ChatSendBody } from "./UWorkChatProvider";

export interface ChatSendResultLike {
  status: number;
  code?: string;
  detail?: string;
  body: Record<string, unknown>;
}

export interface IpcSseFetchDeps {
  /** 内核单次幂等发送（window.uwork.chat.send；ipcSseFetch 不改写载荷）。 */
  send: (input: ChatSendBody) => Promise<ChatSendResultLike>;
  /** 草稿首返 session_id/agent_id 时建立唯一持久 relay；useActiveChat 内幂等。 */
  attachSession: (sessionId: string, agentId: string) => Promise<void>;
  /** relay 信封入站口：useActiveChat 归并 store 后喂给返回 fetch 的 onEvent。 */
  onEvent: (envelope: StreamEnvelope) => void;
}

/** XRequest 自定义 fetch 的选项切片（XRequestOptions 结构子集；不索取索引签名）。 */
export interface IpcSseFetchOptions {
  body?: BodyInit | null;
  signal?: AbortSignal | null;
}

export type IpcSseFetchFn = ((
  baseURL: Parameters<typeof fetch>[0],
  options: IpcSseFetchOptions,
) => Promise<Response>) & {
  /** relay 信封入站：解析终态并解除匹配等待器（store 归并先行，由 useActiveChat 编排）。 */
  onEvent: (envelope: StreamEnvelope) => void;
};

/** 发送失败（unknown/非 200）：错误直达 XRequest onError，不自动重发（§7.1）。 */
export class ChatSendError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, detail?: string) {
    super(detail !== undefined && detail !== "" ? detail : code);
    this.name = "ChatSendError";
    this.status = status;
    this.code = code;
  }
}

interface PendingWait {
  clientMessageId: string;
  replyId: string | null;
  resolve: () => void;
  reject: (error: Error) => void;
}

// 终态集：内核语义 error 终态必随 REPLY_END；error/ERROR 在此为流中断防御（投影 error 不带
// reply_id 时不会命中匹配，携带 reply_id 的防御路径可解除等待）。
const TERMINAL_EVENT_TYPES = new Set([
  "REPLY_END", "CUSTOM:chat_admission_rejected", "CUSTOM:chat_admission_unknown", "error", "ERROR",
]);

/** REQUEST_COMPLETE 单帧 SSE 响应（XRequest sseResponseHandler 消费后 onSuccess 收口）。 */
function requestCompleteResponse(): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: REQUEST_COMPLETE\n\n"));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason instanceof Error ? signal.reason : undefined;
  if (reason !== undefined) return reason;
  const error = new DOMException("The request has been aborted.", "AbortError");
  return error;
}

/** AbortSignal 与 promise 竞速：abort 只取消 renderer 传输（内核侧幂等，由对账兜底）。 */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (signal === undefined || signal === null) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (cause) => { signal.removeEventListener("abort", onAbort); reject(cause); },
    );
  });
}

/** 组装结果读取：main 透传内核 DispatchRecord 形（chat-send.test.ts 同形状）。 */
function dispatchField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function ipcSseFetch(deps: IpcSseFetchDeps): IpcSseFetchFn {
  const waiters = new Map<string, PendingWait>();

  const fetchFn = async (
    _baseURL: Parameters<typeof fetch>[0],
    options: IpcSseFetchOptions,
  ): Promise<Response> => {
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse(typeof options.body === "string" ? options.body : "{}") as Record<string, unknown>;
    } catch {
      raw = {};
    }
    const clientMessageId = typeof raw.client_message_id === "string" ? raw.client_message_id : "";
    if (clientMessageId === "") {
      throw new ChatSendError(422, "CHAT_DISPATCH_INVALID", "缺少 client_message_id");
    }

    // 先登记终态等待器再发送：dispatch_started 可能先于 send 响应抵达 relay
    let resolveWait!: () => void;
    let rejectWait!: (error: Error) => void;
    const waitPromise = new Promise<void>((resolve, reject) => { resolveWait = resolve; rejectWait = reject; });
    waitPromise.catch(() => {}); // abort 抢先解除时避免 unhandled rejection（真实 await 仍按原错误抛出）
    const wait: PendingWait = { clientMessageId, replyId: null, resolve: resolveWait, reject: rejectWait };
    waiters.set(clientMessageId, wait);
    const unregister = (): void => { waiters.delete(clientMessageId); };

    try {
      const abortWatch = options.signal !== undefined && options.signal !== null
        ? (() => {
            const signal = options.signal as AbortSignal;
            const onAbort = (): void => wait.reject(abortError(signal));
            if (signal.aborted) onAbort();
            else signal.addEventListener("abort", onAbort, { once: true });
            return (): void => signal.removeEventListener("abort", onAbort);
          })()
        : (): void => {};

      try {
        // unknown 直接抛错不重试（不自动重发，§7.1/§8.2）；send/attach 均可被 AbortSignal 解除
        const signal = (options.signal ?? null) as AbortSignal | null;
        // 载荷由 XRequest 组装（transformParams 产物 merge），运行期即 ChatSendBody 形
        const result = await abortable(deps.send(raw as unknown as ChatSendBody), signal);
        if (result.status !== 200) {
          throw new ChatSendError(result.status, result.code ?? "CHAT_SEND_FAILED", result.detail);
        }
        const record = result.body;
        if (dispatchField(record, "status") === "unknown"
            || dispatchField(record, "error_code") === "CHAT_RESULT_UNKNOWN") {
          throw new ChatSendError(
            200, "CHAT_RESULT_UNKNOWN", "发送结果未知：等待显式核对，不自动重发",
          );
        }
        if (dispatchField(record, "status") !== "accepted") {
          throw new ChatSendError(
            result.status, result.code ?? "CHAT_SEND_FAILED",
            `发送未受理（status=${dispatchField(record, "status") ?? "未知"}）`,
          );
        }
        const sessionId = dispatchField(record, "session_id");
        const agentId = dispatchField(record, "agent_id");
        if (sessionId !== undefined && agentId !== undefined) {
          await abortable(deps.attachSession(sessionId, agentId), signal); // 草稿建会话后唯一持久 relay
        }
        await waitPromise; // 等匹配 reply 的 REPLY_END / admission_rejected
      } finally {
        abortWatch();
      }
      unregister();
      return requestCompleteResponse();
    } catch (error) {
      unregister();
      throw error;
    }
  };

  const fetch = fetchFn as IpcSseFetchFn;
  fetch.onEvent = (envelope: StreamEnvelope): void => {
    const event = envelope.event;
    if (event.type === "CUSTOM:chat_dispatch_started") {
      const value = typeof event.value === "object" && event.value !== null
        ? event.value as Record<string, unknown>
        : {};
      const cmid = typeof value.client_message_id === "string" ? value.client_message_id : "";
      const replyId = typeof value.reply_id === "string" ? value.reply_id : "";
      const wait = waiters.get(cmid);
      if (wait !== undefined && replyId !== "") wait.replyId = replyId;
      return;
    }
    if (event.type === "TRANSPORT_ERROR") {
      // 代际断线：解除全部等待（重连/snapshot 对账由 useActiveChat 编排）
      for (const wait of waiters.values()) {
        wait.reject(new ChatSendError(503, "CHAT_TRANSPORT_ERROR", "活动流中断"));
      }
      return;
    }
    const replyId = typeof event.reply_id === "string" ? event.reply_id : "";
    if (replyId === "") return;
    // dispatch_started 缺失兜底（2026-12-01 二轮）：单活动槽下把首个无主 reply 事件绑定到等待器，
    // 保证 REQUEST_COMPLETE 能按 REPLY_END 正常解除（否则发送会永久悬挂）
    let unbound: PendingWait | null = null;
    let unboundCount = 0;
    for (const wait of waiters.values()) {
      if (wait.replyId === null) {
        unbound = wait;
        unboundCount += 1;
      }
    }
    if (unbound !== null && unboundCount === 1) unbound.replyId = replyId;
    for (const wait of waiters.values()) {
      if (wait.replyId !== replyId) continue;
      if (TERMINAL_EVENT_TYPES.has(event.type)) wait.resolve();
    }
  };
  return fetch;
}
