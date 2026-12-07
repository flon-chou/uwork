/** 会话状态桥（设计 §8.17.4/§11.17.9）：唯一状态通道的 renderer 消费面。

- 起停由账号驱动（AppShell 常驻）；主进程订阅与重连，renderer 只收投影事件。
- 侧栏查询缓存按 `status_revision` 单调合并；快照重置基线；未知会话触发列表重取。
- 后台完成告知：应用内轻提示（打开会话）；系统通知点击经 `chat:session-open` 打开。
- 未读位置：当前打开会话视为已读；其余按最新终态 `reply_id` 与已读位置等值比较。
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

function patchOf(
  item: SessionStatusItem,
  activeSession: string | null,
  readPositions: Map<string, string | null>,
): Partial<SidebarSessionView> {
  if (item.session_id === activeSession) {
    readPositions.set(item.session_id, item.unread_position);
  }
  const read = readPositions.get(item.session_id) ?? null;
  return {
    name: item.title,
    updated_at: item.updated_at === "" ? undefined : item.updated_at,
    status: displayStatus(item),
    phase: item.phase,
    waiting: item.waiting,
    status_revision: item.status_revision,
    unread_position: item.unread_position,
    last_terminal_state: item.last_terminal_state,
    unread: item.session_id !== activeSession
      && item.unread_position !== null && item.unread_position !== read,
  };
}

function findRow(data: SidebarData | undefined, sessionId: string): SidebarSessionView | null {
  if (data === undefined) return null;
  return [...data.by_session, ...data.spaces.flatMap((space) => space.sessions)]
    .find((row) => row.session_id === sessionId) ?? null;
}

export function SessionStatusBridge() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [noticeApi, noticeHolder] = notification.useNotification();
  const activeSessionRef = useRef<string | null>(null);
  const readPositions = useRef(new Map<string, string | null>());
  const revisions = useRef(new Map<string, number>());
  const readInitialized = useRef(false);

  // 账号切换：关闭旧账号长连接，以新账号重连（状态通道生命周期独立于焦点订阅）。
  useEffect(() => {
    const bridge = (window as { uwork?: typeof window.uwork }).uwork?.chat;
    if (accountId === null || bridge === undefined) return undefined;
    void bridge.startSessionStatus?.();
    return () => { void bridge.stopSessionStatus?.(); };
  }, [accountId]);

  // 当前打开会话视为已读：进入会话即以该行最新终态 reply_id 更新已读位置。
  useEffect(() => {
    const match = /^\/chat\/([^/]+)/.exec(location.pathname);
    const sessionId = match?.[1] ?? null;
    activeSessionRef.current = sessionId;
    if (sessionId === null || accountId === null) return;
    const data = queryClient.getQueryData<SidebarData>(accountKey(accountId, "sidebar"));
    const row = findRow(data, sessionId);
    if (row?.unread_position) {
      readPositions.current.set(sessionId, row.unread_position);
      patchRow(sessionId, { unread: false });
    }
  }, [location.pathname, accountId, queryClient]);

  function patchRow(sessionId: string, patch: Partial<SidebarSessionView>): void {
    queryClient.setQueryData<SidebarData>(accountKey(accountId, "sidebar"), (data) => {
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
    queryClient.setQueryData<SidebarData>(accountKey(accountId, "sidebar"), (data) => {
      if (data === undefined) return data;
      const keep = (rows: SidebarSessionView[]) => rows.filter((row) => row.session_id !== sessionId);
      return {
        ...data,
        by_session: keep(data.by_session),
        spaces: data.spaces.map((space) => ({ ...space, sessions: keep(space.sessions) })),
      };
    });
  }

  useEffect(() => {
    const bridge = (window as { uwork?: typeof window.uwork }).uwork?.chat;
    if (accountId === null || bridge === undefined
      || !bridge.onSessionStatus || !bridge.onSessionNotice) return undefined;
    const accepted = (sessionId: string, revision: number): boolean => {
      if (revision <= (revisions.current.get(sessionId) ?? 0)) return false;
      revisions.current.set(sessionId, revision);
      return true;
    };
    const applyItem = (item: SessionStatusItem): void => {
      const patch = patchOf(item, activeSessionRef.current, readPositions.current);
      patchRow(item.session_id, patch);
    };
    const onStatus = (event: SessionStatusEvent): void => {
      const data = queryClient.getQueryData<SidebarData>(accountKey(accountId, "sidebar"));
      if (event.type === "sessions_snapshot") {
        revisions.current = new Map(event.sessions.map((item) => [item.session_id, item.status_revision]));
        if (!readInitialized.current) {
          // 首帧基线：启动时的历史终态不显示未读；只有此后新到达的终态才标记。
          for (const item of event.sessions) {
            readPositions.current.set(item.session_id, item.unread_position);
          }
          readInitialized.current = true;
        }
        if (data === undefined) return;
        const byId = new Map(event.sessions.map((item) => [item.session_id, item]));
        let unknown = false;
        const applyRows = (rows: SidebarSessionView[]) => rows.flatMap((row) => {
          const item = byId.get(row.session_id);
          if (item === undefined) return [];
          return [{ ...row, ...patchOf(item, activeSessionRef.current, readPositions.current) }];
        });
        queryClient.setQueryData<SidebarData>(accountKey(accountId, "sidebar"), (current) => {
          if (current === undefined) return current;
          return {
            ...current,
            by_session: applyRows(current.by_session),
            spaces: current.spaces.map((space) => ({ ...space, sessions: applyRows(space.sessions) })),
          };
        });
        for (const item of event.sessions) {
          if (findRow(data, item.session_id) === null) unknown = true;
        }
        if (unknown) invalidateSidebar(queryClient);
        return;
      }
      if (event.type === "session_removed") {
        if (!accepted(event.session_id, event.status_revision)) return;
        readPositions.current.delete(event.session_id);
        removeRow(event.session_id);
        return;
      }
      if (event.type === "session_title_changed") {
        if (!accepted(event.session_id, event.status_revision)) return;
        const row = findRow(data, event.session_id);
        if (row === null) { invalidateSidebar(queryClient); return; }
        patchRow(event.session_id, { name: event.title, status_revision: event.status_revision });
        return;
      }
      if (!accepted(event.session.session_id, event.session.status_revision)) return;
      const known = findRow(data, event.session.session_id) !== null;
      applyItem(event.session);
      if (!known) invalidateSidebar(queryClient);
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

  useEffect(() => () => {
    revisions.current.clear();
    readPositions.current.clear();
    readInitialized.current = false;
  }, [accountId]);

  return noticeHolder;
}