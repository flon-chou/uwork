/** 会话状态归属与已读位置 IPC（§8.17.4/§11.17.9）：账号作用域、切换隔离、旧生命周期 no-op、写入 ack。 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface MockNotificationRecord {
  title: string;
  body: string;
  handlers: Map<string, Array<() => void>>;
  closed: number;
  shown: number;
}

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  notifications: [] as MockNotificationRecord[],
  lifecycleListeners: new Set<() => void>(),
}));

vi.mock("electron", () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(channel, handler),
  },
  BrowserWindow: { fromId: () => null },
  Notification: class {
    static isSupported() { return true; }
    private readonly record: MockNotificationRecord;
    constructor(options: { title: string; body?: string }) {
      const record: MockNotificationRecord = {
        title: options.title,
        body: options.body ?? "",
        handlers: new Map<string, Array<() => void>>(),
        closed: 0,
        shown: 0,
      };
      mocks.notifications.push(record);
      this.record = record;
    }
    on(event: string, listener: () => void): void {
      const list = this.record.handlers.get(event) ?? [];
      list.push(listener);
      this.record.handlers.set(event, list);
    }
    show(): void { this.record.shown += 1; }
    close(): void {
      this.record.closed += 1;
      for (const listener of this.record.handlers.get("close") ?? []) listener();
    }
  },
  shell: { openExternal: vi.fn() },
  nativeImage: {
    createFromDataURL: () => ({ addRepresentation: vi.fn(), setTemplateImage: vi.fn() }),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => null,
  supervisor: { request: vi.fn(), ticket: () => "ticket" },
  onActiveAccountChange: (listener: () => void) => {
    mocks.lifecycleListeners.add(listener);
    return () => { mocks.lifecycleListeners.delete(listener); };
  },
}));

import { cancelAllChatStreams, registerChatIpc, type ChatRuntime } from "../chat";

const ACCOUNT_A = "aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbbbbbb";

interface SseEntry {
  stream: ReadableStream<Uint8Array>;
  push(event: Record<string, unknown>): void;
  close(): void;
}

const encoder = new TextEncoder();

function createSse(): SseEntry {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
    cancel() {
      closed = true;
    },
  });
  return {
    stream,
    push(event) {
      if (closed || controllerRef === null) return;
      controllerRef.enqueue(encoder.encode(
        `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`,
      ));
    },
    close() {
      if (!closed && controllerRef !== null) {
        closed = true;
        controllerRef.close();
      }
    },
  };
}

let root: string;
let active: string | null;
let winFocused: boolean;
const requests: Array<{ account: string; signal: AbortSignal | undefined }> = [];
const streams = new Map<string, SseEntry[]>();
const sent: Array<{ channel: string; payload: Record<string, unknown> }> = [];
let requestOverride: ((account: string) => Promise<Response> | null) | null = null;

function fileOf(account: string): string {
  return path.join(root, "accounts", account, "session-read.json");
}

function readFile(account: string): { version: number; read_positions: Record<string, string> } {
  return JSON.parse(readFileSync(fileOf(account), "utf8")) as {
    version: number;
    read_positions: Record<string, string>;
  };
}

function openStream(account: string): { response: Response; entry: SseEntry } {
  const entry = createSse();
  const list = streams.get(account) ?? [];
  list.push(entry);
  streams.set(account, list);
  return {
    entry,
    response: new Response(entry.stream, {
      status: 200, headers: { "content-type": "text/event-stream" },
    }),
  };
}

function latestStream(account: string): SseEntry {
  const list = streams.get(account) ?? [];
  const entry = list[list.length - 1];
  if (entry === undefined) throw new Error(`账号 ${account} 尚未建立状态流`);
  return entry;
}

function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, ...args) as Record<string, unknown>);
}

function statusItem(sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: sessionId,
    agent_id: "agent-a",
    phase: "idle",
    waiting: false,
    title: sessionId,
    updated_at: "2026-12-18T10:00:00Z",
    unread_position: null,
    status_revision: 1,
    last_terminal_state: null,
    ...overrides,
  };
}

function snapshot(sessions: Record<string, unknown>[]): Record<string, unknown> {
  return { type: "sessions_snapshot", sessions };
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

async function startOwner(account: string, expectedRequests = 1): Promise<void> {
  await expect(invoke("chat:startSessionStatus", account)).resolves.toEqual({ ok: true });
  await waitFor(() => requests.filter((request) => request.account === account).length >= expectedRequests);
}

async function waitForSentSnapshot(sessionId: string): Promise<void> {
  await waitFor(() => sent.some((item) => {
    if (item.channel !== "chat:session-status") return false;
    if (item.payload.type !== "sessions_snapshot") return false;
    const sessions = item.payload.sessions as Array<{ session_id?: string }> | undefined;
    return sessions?.some((session) => session.session_id === sessionId) === true;
  }));
}

async function readPositions(account: string): Promise<Record<string, string>> {
  const result = await invoke("chat:getSessionRead", account);
  expect(result.ok).toBe(true);
  return result.read_positions as Record<string, string>;
}

beforeEach(() => {
  mocks.handlers.clear();
  requests.length = 0;
  streams.clear();
  sent.length = 0;
  mocks.notifications.length = 0;
  mocks.lifecycleListeners.clear();
  requestOverride = null;
  active = ACCOUNT_A;
  winFocused = true;
  root = mkdtempSync(path.join(tmpdir(), "uwork-chat-session-read-"));
  process.env.UWORK_DATA_ROOT = root;
  const win = {
    webContents: {
      send: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload }),
    },
    isFocused: () => winFocused,
    // 窗口可见性事实（US-CLI-57；§11.18.4）：抑制通知须同时可见、聚焦且正在显示该会话
    isVisible: () => true,
    isDestroyed: () => false,
    show: vi.fn(),
    focus: vi.fn(),
  };
  const runtime: ChatRuntime = {
    activeAccountId: () => active,
    ticket: (accountId) => `ticket:${accountId}`,
    request: async (_path, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const account = String(headers["x-uwork-kernel-ticket"] ?? "").replace(/^ticket:/, "");
      requests.push({ account, signal: init?.signal ?? undefined });
      const custom = requestOverride?.(account);
      if (custom !== null && custom !== undefined) return custom;
      return openStream(account).response;
    },
  };
  registerChatIpc(() => win as never, runtime);
});

afterEach(() => {
  delete process.env.UWORK_DATA_ROOT;
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("会话状态流与已读 store 同一账号所有权", () => {
  it("停内核前 cancelAllChatStreams 中止会话状态流", async () => {
    await startOwner(ACCOUNT_A);
    const signal = requests.find((request) => request.account === ACCOUNT_A)?.signal;
    expect(signal?.aborted).toBe(false);
    await cancelAllChatStreams();
    expect(signal?.aborted).toBe(true);
  });

  it("正常切换 A→B→A：种子与已读写隔离，旧事件/旧读取/旧已读/旧 stop 均 no-op，B 首份种子只来自 B", async () => {
    await startOwner(ACCOUNT_A);
    const aStream = latestStream(ACCOUNT_A);
    aStream.push(snapshot([
      statusItem("a1", { unread_position: "ra1", last_terminal_state: "completed" }),
    ]));
    await waitForSentSnapshot("a1");
    await expect(readPositions(ACCOUNT_A)).resolves.toEqual({ a1: "ra1" });
    await expect(invoke("chat:markSessionRead", ACCOUNT_A, "a2", "r2")).resolves.toEqual({ ok: true });
    expect(readFile(ACCOUNT_A)).toEqual({
      version: 1, read_positions: { a1: "ra1", a2: "r2" },
    });

    active = ACCOUNT_B;
    await startOwner(ACCOUNT_B);
    // 切换启动先停旧流再绑定：A 的请求信号已 abort
    expect(requests.filter((request) => request.account === ACCOUNT_A)[0]?.signal?.aborted).toBe(true);

    // 旧账号 A 迟到的事件/增量被忽略，不发送、不种子、不裁剪 B
    const sentBefore = sent.length;
    aStream.push(snapshot([statusItem("a-late", { unread_position: "ra-late", status_revision: 2 })]));
    aStream.push({
      type: "session_status",
      session: statusItem("a-late-2", { unread_position: "ra-late-2", status_revision: 2 }),
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sent.length).toBe(sentBefore);

    // 旧账号迟到的读取/已读/停止请求只 no-op
    await expect(invoke("chat:getSessionRead", ACCOUNT_A)).resolves.toEqual({
      ok: false, read_positions: {},
    });
    await expect(invoke("chat:markSessionRead", ACCOUNT_A, "a-late", "ra-late"))
      .resolves.toEqual({ ok: false });
    await expect(invoke("chat:stopSessionStatus", ACCOUNT_A)).resolves.toEqual({ ok: false });

    // B 的第一份种子只来自 B
    const bStream = latestStream(ACCOUNT_B);
    bStream.push(snapshot([
      statusItem("b1", { unread_position: "rb1", last_terminal_state: "completed" }),
    ]));
    await waitForSentSnapshot("b1");
    await expect(readPositions(ACCOUNT_B)).resolves.toEqual({ b1: "rb1" });
    await waitFor(() => existsSync(fileOf(ACCOUNT_B)));
    expect(readFile(ACCOUNT_B)).toEqual({ version: 1, read_positions: { b1: "rb1" } });
    expect(readFile(ACCOUNT_A)).toEqual({
      version: 1, read_positions: { a1: "ra1", a2: "r2" },
    });

    // 旧账号 stop 未停掉 B 流
    bStream.push({
      type: "session_status",
      session: statusItem("b2", { unread_position: "rb2", status_revision: 2 }),
    });
    await waitFor(() => sent.some((item) => item.channel === "chat:session-status"
      && item.payload.type === "session_status"));

    // 切回 A：重载 A 的磁盘已读位置
    active = ACCOUNT_A;
    await startOwner(ACCOUNT_A, 2);
    await expect(readPositions(ACCOUNT_A)).resolves.toEqual({ a1: "ra1", a2: "r2" });

    // 登出只清内存，文件保留
    active = null;
    await expect(invoke("chat:stopSessionStatus", ACCOUNT_A)).resolves.toEqual({ ok: true });
    await expect(invoke("chat:getSessionRead", ACCOUNT_A)).resolves.toEqual({
      ok: false, read_positions: {},
    });
    expect(existsSync(fileOf(ACCOUNT_A))).toBe(true);
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ a1: "ra1", a2: "r2" });
  });

  it("旧流在途响应迟到被忽略，B 首份种子只来自 B", async () => {
    let releaseA: ((response: Response) => void) | null = null;
    requestOverride = (account) => {
      if (account !== ACCOUNT_A) return null;
      return new Promise<Response>((resolve) => { releaseA = resolve; });
    };
    await startOwner(ACCOUNT_A);
    await waitFor(() => releaseA !== null);

    active = ACCOUNT_B;
    await startOwner(ACCOUNT_B);
    const bStream = latestStream(ACCOUNT_B);
    bStream.push(snapshot([
      statusItem("b1", { unread_position: "rb1", last_terminal_state: "completed" }),
    ]));
    await waitForSentSnapshot("b1");
    await expect(readPositions(ACCOUNT_B)).resolves.toEqual({ b1: "rb1" });

    const late = openStream(ACCOUNT_A);
    releaseA!(late.response);
    late.entry.push(snapshot([
      statusItem("a-late", { unread_position: "ra-late", status_revision: 2 }),
    ]));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sent.some((item) => {
      const sessions = item.payload.sessions as Array<{ session_id?: string }> | undefined;
      return sessions?.some((session) => session.session_id === "a-late") === true;
    })).toBe(false);
    await expect(readPositions(ACCOUNT_B)).resolves.toEqual({ b1: "rb1" });
    expect(readFile(ACCOUNT_B)).toEqual({ version: 1, read_positions: { b1: "rb1" } });
  });

  it("并发 start(A)/start(B) 以当前归属为准，旧调用 no-op 且不互相切错绑定", async () => {
    active = ACCOUNT_A;
    const startA = invoke("chat:startSessionStatus", ACCOUNT_A);
    active = ACCOUNT_B;
    const startB = invoke("chat:startSessionStatus", ACCOUNT_B);
    const [resultA, resultB] = await Promise.all([startA, startB]);
    expect(resultA).toEqual({ ok: false });
    expect(resultB).toEqual({ ok: true });
    await waitFor(() => requests.some((request) => request.account === ACCOUNT_B));
    expect(requests.some((request) => request.account === ACCOUNT_A)).toBe(false);

    const bStream = latestStream(ACCOUNT_B);
    bStream.push(snapshot([
      statusItem("b1", { unread_position: "rb1", last_terminal_state: "completed" }),
    ]));
    await waitForSentSnapshot("b1");
    await expect(readPositions(ACCOUNT_B)).resolves.toEqual({ b1: "rb1" });
  });

  it("start flight 放弃或成功后都不残留 pendingStart 阻塞下一次正常挂载", async () => {
    active = ACCOUNT_A;
    const abandoned = invoke("chat:startSessionStatus", ACCOUNT_A);
    active = null;
    await expect(abandoned).resolves.toEqual({ ok: false });
    expect(requests.some((request) => request.account === ACCOUNT_A)).toBe(false);

    active = ACCOUNT_A;
    await startOwner(ACCOUNT_A);
    const stream = latestStream(ACCOUNT_A);
    stream.push(snapshot([
      statusItem("a1", { unread_position: "ra1", last_terminal_state: "completed" }),
    ]));
    await waitForSentSnapshot("a1");
    await expect(readPositions(ACCOUNT_A)).resolves.toEqual({ a1: "ra1" });

    // 成功 flight 结束后同账号重复 start 幂等且不新开流
    await expect(invoke("chat:startSessionStatus", ACCOUNT_A)).resolves.toEqual({ ok: true });
    expect(requests.filter((request) => request.account === ACCOUNT_A)).toHaveLength(1);
  });

  it("停止等待落盘期间账号切换：状态通道已被切换撤销，stop 返回 ok", async () => {
    await startOwner(ACCOUNT_A);
    const stopping = invoke("chat:stopSessionStatus", ACCOUNT_A);
    active = ACCOUNT_B;
    for (const listener of [...mocks.lifecycleListeners]) listener();
    await expect(stopping).resolves.toEqual({ ok: true });
    expect(requests.filter((request) => request.account === ACCOUNT_A)[0]?.signal?.aborted).toBe(true);
  });

  it("鉴权生命周期变化主动撤销状态通道与通知：不等下一次 chat IPC", async () => {
    winFocused = false;
    await startOwner(ACCOUNT_A);
    const aStream = latestStream(ACCOUNT_A);
    aStream.push(snapshot([statusItem("s1")]));
    await waitForSentSnapshot("s1");
    aStream.push({
      type: "session_status",
      session: statusItem("s1", {
        unread_position: "r1", last_terminal_state: "completed", status_revision: 2,
      }),
    });
    await waitFor(() => mocks.notifications.length === 1);
    const notice = mocks.notifications[0]!;
    const sentBefore = sent.length;

    active = null;
    for (const listener of [...mocks.lifecycleListeners]) listener();
    expect(requests.filter((request) => request.account === ACCOUNT_A)[0]?.signal?.aborted).toBe(true);
    expect(notice.closed).toBe(1);

    aStream.push(snapshot([statusItem("a-late", { status_revision: 2 })]));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sent.length).toBe(sentBefore);
    expect(sent.some((item) => {
      const sessions = item.payload.sessions as Array<{ session_id?: string }> | undefined;
      return sessions?.some((session) => session.session_id === "a-late") === true;
    })).toBe(false);
  });

  it("系统通知 click 纳入创建时归属校验：切账号关闭通知，迟到点击不打开旧任务", async () => {
    winFocused = false;
    await startOwner(ACCOUNT_A);
    const aStream = latestStream(ACCOUNT_A);
    aStream.push(snapshot([statusItem("s1")]));
    await waitForSentSnapshot("s1");
    aStream.push({
      type: "session_status",
      session: statusItem("s1", {
        unread_position: "r1", last_terminal_state: "completed", status_revision: 2,
      }),
    });
    await waitFor(() => mocks.notifications.length === 1);
    const first = mocks.notifications[0]!;
    expect(first.shown).toBe(1);
    for (const listener of first.handlers.get("click") ?? []) listener();
    await waitFor(() => sent.some((item) => item.channel === "chat:session-open"));
    const openCount = sent.filter((item) => item.channel === "chat:session-open").length;
    expect(openCount).toBe(1);

    // 第二条系统通知：切账号时随归属关闭，之后点击不再打开旧任务
    aStream.push({
      type: "session_status",
      session: statusItem("s1", {
        unread_position: "r2", last_terminal_state: "failed", status_revision: 3,
      }),
    });
    await waitFor(() => mocks.notifications.length === 2);
    const second = mocks.notifications[1]!;
    expect(second.shown).toBe(1);

    active = ACCOUNT_B;
    await startOwner(ACCOUNT_B);
    expect(second.closed).toBe(1);
    for (const listener of second.handlers.get("click") ?? []) listener();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sent.filter((item) => item.channel === "chat:session-open")).toHaveLength(openCount);
  });
});

describe("会话已读位置 IPC 写入确认与作用域", () => {
  it("markSessionRead 落盘确认后才返回 ok；重启后读位置保留；失败与错账号不宣称已保存", async () => {
    await startOwner(ACCOUNT_A);
    await expect(invoke("chat:markSessionRead", ACCOUNT_A, "s1", "r1"))
      .resolves.toEqual({ ok: true });
    // 无 flush：ok 返回时文件已在磁盘上
    expect(readFile(ACCOUNT_A)).toEqual({ version: 1, read_positions: { s1: "r1" } });

    // 正常退出/重启（同账号重新绑定）读回
    active = null;
    await expect(invoke("chat:stopSessionStatus", ACCOUNT_A)).resolves.toEqual({ ok: true });
    active = ACCOUNT_A;
    await startOwner(ACCOUNT_A, 2);
    await expect(readPositions(ACCOUNT_A)).resolves.toEqual({ s1: "r1" });

    // 写入失败：ok false 且内存不保留未落盘标记
    mkdirSync(fileOf(ACCOUNT_B), { recursive: true });
    active = ACCOUNT_B;
    await startOwner(ACCOUNT_B);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(invoke("chat:markSessionRead", ACCOUNT_B, "secret-session", "secret-reply"))
      .resolves.toEqual({ ok: false });
    await expect(invoke("chat:getSessionRead", ACCOUNT_B)).resolves.toEqual({
      ok: true, read_positions: {},
    });
    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("secret-session");
    expect(logged).not.toContain("secret-reply");

    // 旧账号/非法参数/未登录一律拒绝
    await expect(invoke("chat:markSessionRead", ACCOUNT_A, "s1", "r1"))
      .resolves.toEqual({ ok: false });
    await expect(invoke("chat:getSessionRead", ACCOUNT_A)).resolves.toEqual({
      ok: false, read_positions: {},
    });
    await expect(invoke("chat:markSessionRead", ACCOUNT_B, "", "r1")).resolves.toEqual({ ok: false });
    await expect(invoke("chat:markSessionRead", ACCOUNT_B, "s1", ""))
      .resolves.toEqual({ ok: false });
    await expect(invoke("chat:markSessionRead", 42, "s1", "r1")).resolves.toEqual({ ok: false });
    active = null;
    await expect(invoke("chat:startSessionStatus", ACCOUNT_A)).resolves.toEqual({ ok: false });
    await expect(invoke("chat:markSessionRead", ACCOUNT_A, "s1", "r1"))
      .resolves.toEqual({ ok: false });
    await expect(invoke("chat:getSessionRead", ACCOUNT_A)).resolves.toEqual({
      ok: false, read_positions: {},
    });
  });
});
