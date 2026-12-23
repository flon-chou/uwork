/** 会话状态桥（设计 §8.17.4/§11.17.9）：唯一状态通道的 renderer 消费面。

- 起停由账号驱动（AppShell 常驻）；主进程订阅与重连，renderer 只收投影事件；IPC 携带账号作用域。
- 侧栏查询缓存按 `status_revision` 单调合并；快照重置基线；未知会话触发列表重取。
- 后台完成告知：应用内轻提示（打开会话）；系统通知点击经 `chat:session-open` 打开。
- 已读位置：主进程按账号持久化（`chat:getSessionRead` / `chat:markSessionRead`），每次快照读取一次；
  本地已确认已读与当前打开会话叠加在服务端表之上，迟到读取不得回退。
*/

import { useEffect, useRef } from "react";
import { Button, notification } from "antd";
import { useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { invalidateSidebar } from "./SessionTree";
import type { SidebarSessionView, SidebarSpaceView } from "../api";
import type {
  SessionStatusEvent,
  SessionStatusItem,
  SessionTerminalState,
} from "../../../shared/session-status";

interface SidebarData {
  status?: number;
  detail?: string;
  by_session: SidebarSessionView[];
  spaces: SidebarSpaceView[];
}

const TERMINAL_LABEL: Record<SessionTerminalState, string> = {
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  stopped: "已停止",
  expired: "已过期",
};

function displayStatus(item: SessionStatusItem): SidebarSessionView["status"] {
  if (item.phase === "running") {
    return item.waiting ? "awaiting_confirmation" : "running";
  }
  return item.phase;
}

function unreadOf(
  sessionId: string,
  position: string | null | undefined,
  activeSession: string | null,
  readPositions: Map<string, string>,
): boolean {
  if (sessionId === activeSession) return false;
  if (position === null || position === undefined) return false;
  return position !== (readPositions.get(sessionId) ?? null);
}

function patchOf(
  item: SessionStatusItem,
  activeSession: string | null,
  readPositions: Map<string, string>,
): Partial<SidebarSessionView> {
  return {
    name: item.title,
    updated_at: item.updated_at === "" ? undefined : item.updated_at,
    status: displayStatus(item),
    phase: item.phase,
    waiting: item.waiting,
    status_revision: item.status_revision,
    unread_position: item.unread_position,
    last_terminal_state: item.last_terminal_state,
    unread: unreadOf(item.session_id, item.unread_position, activeSession, readPositions),
  };
}

function findRow(data: SidebarData | undefined, sessionId: string): SidebarSessionView | null {
  if (data === undefined) return null;
  return [...data.by_session, ...data.spaces.flatMap((space) => space.sessions)]
    .find((row) => row.session_id === sessionId) ?? null;
}

function isViewingWindow(): boolean {
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}

export function SessionStatusBridge() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [noticeApi, noticeHolder] = notification.useNotification();
  const activeSessionRef = useRef<string | null>(null);
  const windowActiveRef = useRef<boolean>(isViewingWindow());
  /** 只有窗口可见且聚焦时，当前打开会话才视为正在查看（与主进程通知判据同源）。 */
  const viewedSession = (): string | null => (
    windowActiveRef.current ? activeSessionRef.current : null
  );
  const readPositions = useRef(new Map<string, string>());
  /** 本地已确认/已打开的已读位置：同一账号内迟到整表读取不得把它们回退。 */
  const localReadMarks = useRef(new Map<string, string>());
  const readLoadedRef = useRef(false);
  const revisions = useRef(new Map<string, number>());
  const epochRef = useRef(0);

  const bridgeOf = () => (window as { uwork?: typeof window.uwork }).uwork?.chat;

  function sidebarKey() {
    return accountId === null ? null : accountKey(accountId, "sidebar");
  }

  function recomputeUnread(): void {
    if (!readLoadedRef.current) return;
    const key = sidebarKey();
    if (key === null) return;
    const data = queryClient.getQueryData<SidebarData>(key);
    if (data === undefined) return;
    let changed = false;
    const mapRows = (rows: SidebarSessionView[]) => rows.map((row) => {
      const unread = unreadOf(
        row.session_id, row.unread_position, viewedSession(), readPositions.current,
      );
      if (row.unread === unread) return row;
      changed = true;
      return { ...row, unread };
    });
    const bySession = mapRows(data.by_session);
    const spaces = data.spaces.map((space) => ({ ...space, sessions: mapRows(space.sessions) }));
    if (changed) {
      queryClient.setQueryData<SidebarData>(key, { ...data, by_session: bySession, spaces });
    }
  }

  function patchRow(sessionId: string, patch: Partial<SidebarSessionView>): void {
    const key = sidebarKey();
    if (key === null) return;
    queryClient.setQueryData<SidebarData>(key, (data) => {
      if (data === undefined) return data;
      const mapRows = (rows: SidebarSessionView[]) => rows.map((row) => (
        row.session_id === sessionId ? { ...row, ...patch } : row
      ));
      return {
        ...data,
        by_session: mapRows(data.by_session),
        spaces: data.spaces.map((space) => ({ ...space, sessions: mapRows(space.sessions) })),
      };
    });
  }

  function removeRow(sessionId: string): void {
    const key = sidebarKey();
    if (key === null) return;
    queryClient.setQueryData<SidebarData>(key, (data) => {
      if (data === undefined) return data;
      const keep = (rows: SidebarSessionView[]) => rows.filter((row) => row.session_id !== sessionId);
      return {
        ...data,
        by_session: keep(data.by_session),
        spaces: data.spaces.map((space) => ({ ...space, sessions: keep(space.sessions) })),
      };
    });
  }

  /** 合并服务端读表：本地已确认已读叠加其上，避免同账号迟到读取回退当前已读。 */
  function applyServerReadPositions(server: Record<string, string>): void {
    const merged = new Map<string, string>(Object.entries(server));
    for (const [sessionId, replyId] of localReadMarks.current) {
      merged.set(sessionId, replyId);
    }
    readPositions.current = merged;
    readLoadedRef.current = true;
  }

  function markViewed(sessionId: string, replyId: string | null | undefined): void {
    if (replyId === null || replyId === undefined || replyId === "") return;
    const scope = accountId;
    if (scope === null) return;
    if (readPositions.current.get(sessionId) === replyId) return;
    const epoch = epochRef.current;
    readPositions.current.set(sessionId, replyId);
    localReadMarks.current.set(sessionId, replyId);
    const bridge = bridgeOf();
    if (bridge?.markSessionRead === undefined) return;
    const rollback = (): void => {
      if (epoch !== epochRef.current) return;
      if (localReadMarks.current.get(sessionId) !== replyId) return;
      localReadMarks.current.delete(sessionId);
      if (readPositions.current.get(sessionId) === replyId) {
        readPositions.current.delete(sessionId);
      }
      recomputeUnread();
    };
    void bridge.markSessionRead(scope, sessionId, replyId).then((result) => {
      if (result?.ok === true) return;
      rollback();
    }, rollback);
  }

  function syncActiveRead(): void {
    const active = viewedSession();
    const key = sidebarKey();
    if (active === null || key === null) return;
    const row = findRow(queryClient.getQueryData<SidebarData>(key), active);
    if (row?.unread_position !== null && row?.unread_position !== undefined) {
      markViewed(active, row.unread_position);
    }
  }

  // 账号切换：关闭旧账号长连接，以新账号重连（状态通道生命周期独立于焦点订阅；两端口径均带账号作用域）。
  useEffect(() => {
    const bridge = bridgeOf();
    if (accountId === null || bridge === undefined) return undefined;
    void bridge.startSessionStatus?.(accountId);
    return () => { void bridge.stopSessionStatus?.(accountId); };
  }, [accountId]);

  // 账号级内存态清理与旧异步结果作废。
  useEffect(() => {
    epochRef.current += 1;
    revisions.current.clear();
    readPositions.current.clear();
    localReadMarks.current.clear();
    readLoadedRef.current = false;
    return () => {
      epochRef.current += 1;
      revisions.current.clear();
      readPositions.current.clear();
      localReadMarks.current.clear();
      readLoadedRef.current = false;
    };
  }, [accountId]);

  // 侧栏查询数据晚到/刷新时补齐未查看计算与当前会话已读标记。
  useEffect(() => {
    if (accountId === null) return undefined;
    const key = accountKey(accountId, "sidebar");
    return queryClient.getQueryCache().subscribe((event) => {
      const queryKey = event.query.queryKey;
      if (queryKey[0] !== "account" || queryKey[1] !== accountId || queryKey[2] !== "sidebar") return;
      if (queryClient.getQueryData<SidebarData>(key) === undefined) return;
      syncActiveRead();
      recomputeUnread();
    });
  }, [accountId, queryClient]);

  // 当前打开会话视为已读：进入会话且窗口可见聚焦时标记该行已读并落盘；
  // 窗口隐藏/失焦时只记录活动会话，不标已读（恢复可见聚焦后才标）。
  useEffect(() => {
    const match = /^\/chat\/([^/]+)/.exec(location.pathname);
    const sessionId = match?.[1] ?? null;
    activeSessionRef.current = sessionId;
    if (sessionId === null || accountId === null) return;
    const row = findRow(
      queryClient.getQueryData<SidebarData>(accountKey(accountId, "sidebar")),
      sessionId,
    );
    if (windowActiveRef.current && row?.unread_position !== null && row?.unread_position !== undefined) {
      markViewed(sessionId, row.unread_position);
    }
    patchRow(sessionId, {
      unread: unreadOf(sessionId, row?.unread_position, viewedSession(), readPositions.current),
    });
    recomputeUnread();
  }, [location.pathname, accountId, queryClient]);

  // 窗口可见/焦点事实变化：恢复可见聚焦才把当前会话标为已读；隐藏/失焦不误标。
  useEffect(() => {
    const syncWindowActive = (): void => {
      windowActiveRef.current = isViewingWindow();
      if (windowActiveRef.current) syncActiveRead();
      recomputeUnread();
    };
    document.addEventListener("visibilitychange", syncWindowActive);
    window.addEventListener("focus", syncWindowActive);
    window.addEventListener("blur", syncWindowActive);
    return () => {
      document.removeEventListener("visibilitychange", syncWindowActive);
      window.removeEventListener("focus", syncWindowActive);
      window.removeEventListener("blur", syncWindowActive);
    };
  }, [accountId, queryClient]);

  useEffect(() => {
    const bridge = bridgeOf();
    if (accountId === null || bridge === undefined
      || !bridge.onSessionStatus || !bridge.onSessionNotice) return undefined;
    const epoch = epochRef.current;
    const key = accountKey(accountId, "sidebar");
    const accepted = (sessionId: string, revision: number): boolean => {
      if (revision <= (revisions.current.get(sessionId) ?? 0)) return false;
      revisions.current.set(sessionId, revision);
      return true;
    };
    const refreshReadPositions = async (): Promise<void> => {
      const loaded = await bridge.getSessionRead?.(accountId);
      if (epoch !== epochRef.current) return;
      if (loaded !== undefined && loaded !== null && loaded.ok === true) {
        applyServerReadPositions(loaded.read_positions);
      }
    };
    const applyItem = (item: SessionStatusItem): void => {
      patchRow(item.session_id, patchOf(item, viewedSession(), readPositions.current));
    };
    const handleEvent = async (event: SessionStatusEvent): Promise<void> => {
      if (epoch !== epochRef.current) return;
      if (event.type === "sessions_snapshot") {
        // 主进程转发快照前已完成首次种子落盘；每次快照读取一次（合并并发/重复触发必要性低，仅在快照点读）
        await refreshReadPositions();
        if (epoch !== epochRef.current) return;
        revisions.current = new Map(event.sessions.map((item) => [item.session_id, item.status_revision]));
        for (const item of event.sessions) {
          if (item.session_id === viewedSession()) {
            markViewed(item.session_id, item.unread_position);
          }
        }
        const data = queryClient.getQueryData<SidebarData>(key);
        if (data !== undefined) {
          const byId = new Map(event.sessions.map((item) => [item.session_id, item]));
          const applyRows = (rows: SidebarSessionView[]) => rows.flatMap((row) => {
            const item = byId.get(row.session_id);
            if (item === undefined) return [];
            return [{ ...row, ...patchOf(item, viewedSession(), readPositions.current) }];
          });
          queryClient.setQueryData<SidebarData>(key, (current) => {
            if (current === undefined) return current;
            return {
              ...current,
              by_session: applyRows(current.by_session),
              spaces: current.spaces.map((space) => ({ ...space, sessions: applyRows(space.sessions) })),
            };
          });
          let unknown = false;
          for (const item of event.sessions) {
            if (findRow(data, item.session_id) === null) unknown = true;
          }
          if (unknown) invalidateSidebar(queryClient);
        }
        syncActiveRead();
        recomputeUnread();
        return;
      }
      if (event.type === "session_removed") {
        if (!accepted(event.session_id, event.status_revision)) return;
        readPositions.current.delete(event.session_id);
        localReadMarks.current.delete(event.session_id);
        removeRow(event.session_id);
        return;
      }
      if (event.type === "session_title_changed") {
        if (!accepted(event.session_id, event.status_revision)) return;
        const data = queryClient.getQueryData<SidebarData>(key);
        const row = findRow(data, event.session_id);
        if (row === null) { invalidateSidebar(queryClient); return; }
        patchRow(event.session_id, { name: event.title, status_revision: event.status_revision });
        return;
      }
      if (!accepted(event.session.session_id, event.session.status_revision)) return;
      if (event.session.session_id === viewedSession()) {
        markViewed(event.session.session_id, event.session.unread_position);
      }
      const data = queryClient.getQueryData<SidebarData>(key);
      const known = findRow(data, event.session.session_id) !== null;
      applyItem(event.session);
      if (!known) invalidateSidebar(queryClient);
    };

    let queue: Promise<void> = Promise.resolve();
    const onStatus = (event: SessionStatusEvent): void => {
      queue = queue.then(() => handleEvent(event)).catch(() => undefined);
    };
    const offStatus = bridge.onSessionStatus(onStatus);

    const offNotice = bridge.onSessionNotice((notice) => {
      noticeApi.open({
        key: `session-notice:${notice.session_id}:${notice.terminal}`,
        message: `${TERMINAL_LABEL[notice.terminal]} · ${notice.title || "未命名会话"}`,
        description: "后台会话有新进展",
        actions: (
          <Button size="small" type="primary"
            onClick={() => navigate(`/chat/${notice.session_id}/${notice.agent_id}`)}>
            打开会话
          </Button>
        ),
      });
    });
    const offOpen = bridge.onSessionOpen?.((target) => {
      navigate(`/chat/${target.session_id}/${target.agent_id}`);
    });
    return () => {
      offStatus();
      offNotice();
      offOpen?.();
    };
  }, [accountId, queryClient, navigate, noticeApi]);

  return noticeHolder;
}
