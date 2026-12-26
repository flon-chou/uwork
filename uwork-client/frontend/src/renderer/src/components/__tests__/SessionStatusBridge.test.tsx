/** 会话状态桥（§8.17.4/§11.17.9）：行尾状态槽渲染、已读持久化读写、打开/新终态即读、首帧种子。 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { authStore } from "../../authStore";
import type { SidebarSessionView, SidebarSpaceView } from "../../api";
import type { SessionNotice, SessionStatusEvent, SessionStatusItem } from "../../../../shared/session-status";
import { SessionStatusBridge } from "../SessionStatusBridge";
import { SessionTree } from "../SessionTree";

const ACCOUNT = "aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbbbbbb";

let statusListeners: Set<(event: SessionStatusEvent) => void>;
let noticeListeners: Set<(notice: SessionNotice) => void>;
let readPositions: Record<string, string>;
type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };
let listSessions: Mock<() => Promise<{ status: number } & SidebarView>>;
let getSessionRead: Mock<(accountId: string) => Promise<{ ok: boolean; read_positions: Record<string, string> }>>;
let markSessionRead: Mock<(accountId: string, sessionId: string, replyId: string) => Promise<{ ok: boolean }>>;
let startSessionStatus: Mock<(accountId: string) => Promise<{ ok: boolean }>>;
let stopSessionStatus: Mock<(accountId: string) => Promise<{ ok: boolean }>>;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}
function row(overrides: Partial<SidebarSessionView> & { session_id: string; name: string }): SidebarSessionView {
  return {
    agent_id: "a1",
    updated_at: "2026-12-18T10:00:00Z",
    status: "idle",
    model: "model-a",
    ...overrides,
  };
}

function statusItem(overrides: Partial<SessionStatusItem> & { session_id: string }): SessionStatusItem {
  return {
    agent_id: "a1",
    phase: "idle",
    waiting: false,
    title: overrides.session_id,
    updated_at: "2026-12-18T10:00:00Z",
    unread_position: null,
    status_revision: 1,
    last_terminal_state: null,
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname}</div>;
}

function renderBridge(
  view: { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] },
  route = "/chat",
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <SessionStatusBridge />
        <SessionTree collapsed={false} />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function emitStatus(event: SessionStatusEvent): Promise<void> {
  await act(async () => {
    for (const listener of [...statusListeners]) listener(event);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  statusListeners = new Set();
  noticeListeners = new Set();
  readPositions = {};
  listSessions = vi.fn(async () => ({ status: 200, by_session: [], spaces: [] }));
  getSessionRead = vi.fn(async (_accountId: string) => ({
    ok: true, read_positions: { ...readPositions },
  }));
  markSessionRead = vi.fn(async (_accountId: string, sessionId: string, replyId: string) => {
    readPositions = { ...readPositions, [sessionId]: replyId };
    return { ok: true };
  });
  startSessionStatus = vi.fn(async (_accountId: string) => ({ ok: true }));
  stopSessionStatus = vi.fn(async (_accountId: string) => ({ ok: true }));
  authStore.set({ accountId: ACCOUNT, email: "preview@example.com" });
  vi.stubGlobal("uwork", {
    chat: {
      listSessions,
      getSessionRead,
      markSessionRead,
      startSessionStatus,
      stopSessionStatus,
      onSessionStatus: (listener: (event: SessionStatusEvent) => void) => {
        statusListeners.add(listener);
        return () => { statusListeners.delete(listener); };
      },
      onSessionNotice: (listener: (notice: SessionNotice) => void) => {
        noticeListeners.add(listener);
        return () => { noticeListeners.delete(listener); };
      },
      onSessionOpen: () => () => {},
    },
    workspace: {},
  });
});

afterEach(() => {
  authStore.set(null);
  vi.unstubAllGlobals();
});

describe("SessionStatusBridge 行尾状态槽", () => {
  it("快照后按优先级显示转圈/橙点/绿点/红点，已查看不显示且撤销常驻失败点；可访问名暴露状态", async () => {
    readPositions = { "s-read": "r-read", "s-viewed-fail": "r-vf" };
    const view: SidebarView = {
      by_session: [
        row({ session_id: "s-run", name: "运行中任务", status: "running" }),
        row({ session_id: "s-wait", name: "等待任务", status: "awaiting_confirmation" }),
        row({ session_id: "s-done", name: "完成任务", status: "idle" }),
        row({ session_id: "s-fail", name: "失败任务", status: "failed" }),
        row({ session_id: "s-read", name: "已读任务", status: "idle" }),
        row({ session_id: "s-viewed-fail", name: "已读失败任务", status: "failed" }),
      ],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("运行中任务");
    // 侧栏长列表默认只露出前 5 条：先展开，第六条任务才进入列表（状态槽覆盖需全部 6 条）
    await userEvent.click(await screen.findByRole("button", { name: "展开更多最近任务" }));

    await emitStatus({
      type: "sessions_snapshot",
      sessions: [
        statusItem({ session_id: "s-run", phase: "running", title: "运行中任务" }),
        statusItem({ session_id: "s-wait", phase: "running", waiting: true, title: "等待任务", status_revision: 2 }),
        statusItem({
          session_id: "s-done", title: "完成任务", unread_position: "r-done",
          last_terminal_state: "completed", status_revision: 3,
        }),
        statusItem({
          session_id: "s-fail", phase: "failed", title: "失败任务", unread_position: "r-fail",
          last_terminal_state: "failed", status_revision: 4,
        }),
        statusItem({
          session_id: "s-read", title: "已读任务", unread_position: "r-read",
          last_terminal_state: "completed", status_revision: 5,
        }),
        statusItem({
          session_id: "s-viewed-fail", phase: "failed", title: "已读失败任务", unread_position: "r-vf",
          last_terminal_state: "failed", status_revision: 6,
        }),
      ],
    });

    const runButton = await screen.findByRole("button", { name: "运行中任务，运行中" });
    const runRow = runButton.closest("li")!;
    const spinner = runRow.querySelector(".uw-row-affordance .uw-session-status-spinner");
    expect(spinner).not.toBeNull();
    expect(spinner).toHaveAttribute("aria-hidden", "true");
    expect(runRow.querySelector(".uw-row-affordance .anticon-loading")).not.toBeNull();

    const waitRow = screen.getByRole("button", { name: "等待任务，等待确认" }).closest("li")!;
    expect(waitRow.querySelector(".uw-row-affordance .uw-session-status-waiting")).not.toBeNull();

    const doneRow = screen.getByRole("button", { name: "完成任务，有新结果：已完成" }).closest("li")!;
    expect(doneRow.querySelector(".uw-row-affordance .uw-session-status-completed")).not.toBeNull();

    const failRow = screen.getByRole("button", { name: "失败任务，有新结果：失败或中断" }).closest("li")!;
    expect(failRow.querySelector(".uw-row-affordance .uw-session-status-failed")).not.toBeNull();

    const readRow = screen.getByRole("button", { name: "已读任务" }).closest("li")!;
    expect(readRow.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();

    const viewedFailRow = screen.getByRole("button", { name: "已读失败任务" }).closest("li")!;
    expect(viewedFailRow.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();

    // 原标题前未读点撤销
    expect(document.querySelector(".uw-session-unread")).toBeNull();
  });

  it("当前打开的会话行同样显示运行中转圈", async () => {
    const view: SidebarView = {
      by_session: [
        row({ session_id: "s-run", name: "当前运行任务", status: "running" }),
        row({ session_id: "s-other", name: "其他任务", status: "idle" }),
      ],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view, "/chat/s-run/a1");
    await screen.findByText("当前运行任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [
        statusItem({ session_id: "s-run", phase: "running", title: "当前运行任务" }),
        statusItem({ session_id: "s-other", title: "其他任务" }),
      ],
    });
    const button = await screen.findByRole("button", { name: "当前运行任务，运行中" });
    const rowElement = button.closest("li")!;
    expect(rowElement).toHaveClass("ant-conversations-item-active");
    expect(rowElement.querySelector(".uw-row-affordance .uw-session-status-spinner")).not.toBeNull();
  });

  it("打开未查看会话即标记已读并落盘，圆点消失", async () => {
    const view: SidebarView = {
      by_session: [row({ session_id: "s-done", name: "完成任务", status: "idle" })],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("完成任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [statusItem({
        session_id: "s-done", title: "完成任务", unread_position: "r-done",
        last_terminal_state: "completed",
      })],
    });
    const button = await screen.findByRole("button", { name: "完成任务，有新结果：已完成" });
    expect(button.closest("li")!.querySelector(".uw-row-affordance .uw-session-status-completed")).not.toBeNull();

    await userEvent.click(button);
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s-done/a1"));
    await waitFor(() => expect(markSessionRead).toHaveBeenCalledWith(ACCOUNT, "s-done", "r-done"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "完成任务" })).toBeInTheDocument();
    });
    expect(document.querySelector(".uw-session-status-completed")).toBeNull();
  });

  it("当前会话出现新终态时立即标记已读，不显示未查看标记", async () => {
    const view: SidebarView = {
      by_session: [row({ session_id: "s-run", name: "运行任务", status: "running" })],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view, "/chat/s-run/a1");
    await screen.findByText("运行任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [statusItem({ session_id: "s-run", phase: "running", title: "运行任务" })],
    });
    await screen.findByRole("button", { name: "运行任务，运行中" });

    await emitStatus({
      type: "session_status",
      session: statusItem({
        session_id: "s-run", phase: "idle", title: "运行任务", unread_position: "r-new",
        last_terminal_state: "completed", status_revision: 2,
      }),
    });
    await waitFor(() => expect(markSessionRead).toHaveBeenCalledWith(ACCOUNT, "s-run", "r-new"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "运行任务" })).toBeInTheDocument();
    });
    expect(document.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
  });

  it("首帧快照已含当前会话终态时立即标记已读", async () => {
    const view: SidebarView = {
      by_session: [row({ session_id: "s-active", name: "当前任务", status: "idle" })],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view, "/chat/s-active/a1");
    await screen.findByText("当前任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [statusItem({
        session_id: "s-active", title: "当前任务", unread_position: "r-old",
        last_terminal_state: "completed", status_revision: 3,
      })],
    });
    await waitFor(() => expect(markSessionRead).toHaveBeenCalledWith(ACCOUNT, "s-active", "r-old"));
    expect(screen.getByRole("button", { name: "当前任务" })).toBeInTheDocument();
    expect(document.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
  });

  it("快照后读取主进程首帧种子，历史会话不一次性全亮；单次快照只读取一次", async () => {
    getSessionRead.mockImplementation(async (_accountId: string) => ({
      ok: true, read_positions: { "s-a": "r-a", "s-b": "r-b" },
    }));
    const view: SidebarView = {
      by_session: [
        row({ session_id: "s-a", name: "会话甲", status: "idle" }),
        row({ session_id: "s-b", name: "会话乙", status: "idle" }),
      ],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("会话甲");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [
        statusItem({
          session_id: "s-a", title: "会话甲", unread_position: "r-a",
          last_terminal_state: "completed",
        }),
        statusItem({
          session_id: "s-b", title: "会话乙", unread_position: "r-b",
          last_terminal_state: "completed", status_revision: 2,
        }),
      ],
    });
    await waitFor(() => expect(getSessionRead).toHaveBeenCalledWith(ACCOUNT));
    expect(getSessionRead).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "会话甲" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会话乙" })).toBeInTheDocument();
    expect(document.querySelector(".uw-row-affordance .uw-session-status")).toBeNull();
  });

  it("首次快照读取延迟期间打开会话：迟到读取不覆盖已读位置，且不重复读取", async () => {
    const pending = deferred<{ ok: boolean; read_positions: Record<string, string> }>();
    getSessionRead.mockImplementationOnce(() => pending.promise);
    const view: SidebarView = {
      by_session: [
        row({
          session_id: "s-done", name: "完成任务", status: "idle",
          unread_position: "r-done", last_terminal_state: "completed",
        }),
        row({
          session_id: "s-other", name: "其他任务", status: "idle",
          unread_position: "r-other", last_terminal_state: "completed",
        }),
      ],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("完成任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [
        statusItem({
          session_id: "s-done", title: "完成任务", unread_position: "r-done",
          last_terminal_state: "completed",
        }),
        statusItem({
          session_id: "s-other", title: "其他任务", unread_position: "r-other",
          last_terminal_state: "completed", status_revision: 2,
        }),
      ],
    });
    await waitFor(() => expect(getSessionRead).toHaveBeenCalledTimes(1));
    expect(getSessionRead).toHaveBeenCalledWith(ACCOUNT);

    await userEvent.click(screen.getByRole("button", { name: /^完成任务/ }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s-done/a1"));
    await waitFor(() => expect(markSessionRead).toHaveBeenCalledWith(ACCOUNT, "s-done", "r-done"));

    // 迟到读取返回缺 s-done 的旧表：不得覆盖本地已确认已读
    await act(async () => {
      pending.resolve({ ok: true, read_positions: { "s-other": "r-old" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "完成任务" })).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "其他任务，有新结果：已完成" })).toBeInTheDocument();
    expect(getSessionRead).toHaveBeenCalledTimes(1);
    expect(markSessionRead).toHaveBeenCalledTimes(1);
  });

  it("重新取快照的延迟读取期间点击已读不被回退，不重复读取", async () => {
    const pending = deferred<{ ok: boolean; read_positions: Record<string, string> }>();
    let calls = 0;
    getSessionRead.mockImplementation((_accountId: string) => {
      calls += 1;
      if (calls === 1) return Promise.resolve({ ok: true, read_positions: {} });
      return pending.promise;
    });
    const view: SidebarView = {
      by_session: [
        row({ session_id: "s-done", name: "完成任务", status: "idle" }),
        row({ session_id: "s-other", name: "其他任务", status: "idle" }),
      ],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("完成任务");
    const snapshotEvent: SessionStatusEvent = {
      type: "sessions_snapshot",
      sessions: [
        statusItem({
          session_id: "s-done", title: "完成任务", unread_position: "r-done",
          last_terminal_state: "completed",
        }),
        statusItem({
          session_id: "s-other", title: "其他任务", unread_position: "r-other",
          last_terminal_state: "completed", status_revision: 2,
        }),
      ],
    };
    await emitStatus(snapshotEvent);
    await screen.findByRole("button", { name: "完成任务，有新结果：已完成" });
    expect(getSessionRead).toHaveBeenCalledTimes(1);

    await emitStatus(snapshotEvent);
    await waitFor(() => expect(getSessionRead).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole("button", { name: "完成任务，有新结果：已完成" }));
    await waitFor(() => expect(markSessionRead).toHaveBeenCalledWith(ACCOUNT, "s-done", "r-done"));

    await act(async () => {
      pending.resolve({ ok: true, read_positions: {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "完成任务" })).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "其他任务，有新结果：已完成" })).toBeInTheDocument();
    expect(getSessionRead).toHaveBeenCalledTimes(2);
  });

  it("账号切换后旧账号迟到读取不作用新账号，start/stop 携带账号作用域", async () => {
    const pendingA = deferred<{ ok: boolean; read_positions: Record<string, string> }>();
    getSessionRead.mockImplementation((accountId: string) => {
      if (accountId === ACCOUNT) return pendingA.promise;
      return Promise.resolve({ ok: true, read_positions: {} });
    });
    const view: SidebarView = {
      by_session: [row({
        session_id: "s-b", name: "乙任务", status: "idle",
        unread_position: "r-b", last_terminal_state: "completed",
      })],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("乙任务");
    await emitStatus({
      type: "sessions_snapshot",
      sessions: [statusItem({
        session_id: "s-b", title: "乙任务", unread_position: "r-b",
        last_terminal_state: "completed",
      })],
    });
    await waitFor(() => expect(getSessionRead).toHaveBeenCalledWith(ACCOUNT));
    expect(startSessionStatus).toHaveBeenCalledWith(ACCOUNT);

    await act(async () => {
      authStore.set({ accountId: ACCOUNT_B, email: "b@example.com" });
    });
    await waitFor(() => expect(stopSessionStatus).toHaveBeenCalledWith(ACCOUNT));
    await waitFor(() => expect(startSessionStatus).toHaveBeenCalledWith(ACCOUNT_B));

    await emitStatus({
      type: "sessions_snapshot",
      sessions: [statusItem({
        session_id: "s-b", title: "乙任务", unread_position: "r-b",
        last_terminal_state: "completed",
      })],
    });
    await waitFor(() => expect(getSessionRead).toHaveBeenCalledWith(ACCOUNT_B));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "乙任务，有新结果：已完成" })).toBeInTheDocument();
    });

    // 旧账号 A 的延迟读取即便返回会误标记 s-b 的表，也不得作用新账号
    await act(async () => {
      pendingA.resolve({ ok: true, read_positions: { "s-b": "r-b" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole("button", { name: "乙任务，有新结果：已完成" })).toBeInTheDocument();
  });

  it("后台完成告知仍按会话终态弹出并可打开会话", async () => {
    const view: SidebarView = {
      by_session: [row({ session_id: "s-n", name: "通知任务", status: "idle" })],
      spaces: [],
    };
    listSessions.mockResolvedValue({ status: 200, ...view });
    renderBridge(view);
    await screen.findByText("通知任务");
    await act(async () => {
      for (const listener of [...noticeListeners]) {
        listener({
          session_id: "s-n", agent_id: "a1", title: "通知任务", terminal: "completed",
        });
      }
    });
    expect(await screen.findByText("已完成 · 通知任务")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /打开会话/ }));
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/chat/s-n/a1"));
  });
});
