import { FolderOutlined, MessageOutlined, StopOutlined } from "@ant-design/icons";
import { Conversations } from "@ant-design/x";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Tag, Typography, message } from "antd";
import { useState, type ComponentProps, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import type { SidebarSessionView, SidebarSpaceView } from "../api";

type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };
type ConversationItems = NonNullable<ComponentProps<typeof Conversations>["items"]>;

const EMPTY_VIEW: SidebarView = { by_session: [], spaces: [] };
export const SIDEBAR_QUERY_KEY = ["chat", "sidebar"] as const;

export function invalidateSidebar(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: SIDEBAR_QUERY_KEY });
}

function sessionLabel(session: SidebarSessionView): string {
  return session.name === "" ? "未命名会话" : session.name;
}

function sessionTime(value: string): string {
  if (value === "") return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function allSessions(view: SidebarView): SidebarSessionView[] {
  return [...view.by_session, ...view.spaces.flatMap((space) => space.sessions)];
}

export function SessionTree({ collapsed }: { collapsed: boolean }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [expandedKeys, setExpandedKeys] = useState(["按会话", "自定义空间"]);
  const { data, isPending, error, refetch } = useQuery({
    queryKey: SIDEBAR_QUERY_KEY,
    queryFn: async () => {
      const result = await window.uwork.chat.listSessions();
      if (result.status !== 200) throw new Error(result.detail ?? "本地内核未就绪");
      return result;
    },
  });
  const migrate = useMutation({
    mutationFn: (input: { sessionId: string; target: string }) =>
      window.uwork.workspace.migrate(input.sessionId, input.target),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("会话已迁移");
        invalidateSidebar(queryClient);
      } else {
        message.error(String(outcome.body.detail ?? "迁移失败"));
      }
    },
    onError: (cause) => message.error(`迁移失败：${String(cause)}`),
  });

  if (collapsed) return null;
  if (isPending) return <div className="uw-tree" aria-label="会话与空间列表">会话列表加载中…</div>;
  if (error !== null) {
    return (
      <div className="uw-tree" aria-label="会话与空间列表">
        <div className="uw-tree-error" role="status">
          <span>会话列表暂不可用</span>
          <button type="button" className="uw-tree-retry" onClick={() => void refetch()}>重试</button>
        </div>
      </div>
    );
  }

  const view = data ?? EMPTY_VIEW;
  const currentSession = /^\/chat\/([^/]+)\/([^/]+)/.exec(location.pathname)?.[1] ?? null;
  const waiting = allSessions(view).find((session) =>
    session.session_id === currentSession && session.status === "awaiting_confirmation");
  const currentSpaceOf = (sessionId: string) => view.spaces.find((space) =>
    space.sessions.some((session) => session.session_id === sessionId))?.space_id;

  const activate = (key: string) => {
    if (key.startsWith("space:")) {
      navigate(`/workspace?space=${encodeURIComponent(key.slice(6))}`);
      return;
    }
    const session = allSessions(view).find((item) => item.session_id === key);
    if (session !== undefined) navigate(`/chat/${session.session_id}/${session.agent_id}`);
  };
  const onItemKeyDown = (event: KeyboardEvent<HTMLLIElement>, key: string) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      activate(key);
    }
  };
  const sessionItem = (session: SidebarSessionView, group: string): ConversationItems[number] => ({
    key: session.session_id,
    group,
    icon: <MessageOutlined />,
    tabIndex: 0,
    role: "button",
    "aria-current": session.session_id === currentSession ? "true" : undefined,
    "aria-label": sessionLabel(session),
    onKeyDown: (event) => onItemKeyDown(event, session.session_id),
    label: (
      <span className="uw-session-label">
        <span className="uw-session-name">{sessionLabel(session)}</span>
        <span className="uw-session-meta">
          <span>{sessionTime(session.updated_at)}</span>
          {session.model !== "" && <span>{session.model}</span>}
          {session.status === "running" && <Tag color="processing">运行中</Tag>}
          {session.status === "awaiting_confirmation" && <Tag color="warning">等待确认</Tag>}
        </span>
      </span>
    ),
  });

  const items: ConversationItems = view.by_session.length === 0
    ? [{ key: "empty-by", group: "按会话", disabled: true, label: "暂无会话，点「新会话」开始" }]
    : view.by_session.map((session) => sessionItem(session, "按会话"));
  if (view.spaces.length === 0) {
    items.push({ key: "empty-spaces", group: "自定义空间", disabled: true, label: "暂无自定义空间" });
  } else {
    for (const space of view.spaces) {
      const key = `space:${space.space_id}`;
      items.push({
        key, group: "自定义空间", icon: <FolderOutlined />, tabIndex: 0, role: "button",
        "aria-label": `管理空间 ${space.name}`,
        onKeyDown: (event) => onItemKeyDown(event, key),
        label: <span className="uw-space-node-label">{space.name}<span>{space.sessions.length}</span></span>,
      });
      for (const session of space.sessions) items.push(sessionItem(session, "自定义空间"));
    }
  }

  const menu = (conversation: { key: string }) => {
    if (conversation.key.startsWith("space:")) {
      return { items: [{ key: "manage", label: "管理空间", onClick: () => activate(conversation.key) }] };
    }
    const session = allSessions(view).find((item) => item.session_id === conversation.key);
    if (session === undefined) return { items: [] };
    const currentSpace = currentSpaceOf(session.session_id);
    const busyReason = session.status === "running" ? "会话运行中，不能迁移" : "等待工具确认，不能迁移";
    return {
      items: view.spaces.map((space) => ({
        key: space.space_id,
        label: `迁移到 ${space.name}`,
        disabled: session.status !== "idle" || currentSpace === space.space_id,
        title: session.status !== "idle" ? busyReason : currentSpace === space.space_id ? "已在该空间" : undefined,
        onClick: () => migrate.mutate({ sessionId: session.session_id, target: space.space_id }),
      })),
      trigger: (
        <Button size="small" type="text" aria-label={`迁移会话 ${sessionLabel(session)}`}>迁移</Button>
      ),
    };
  };

  return (
    <div className="uw-tree" aria-label="会话与空间列表" aria-busy={isPending || undefined}>
      <Conversations
        items={items}
        activeKey={currentSession ?? undefined}
        onActiveChange={(key) => activate(key)}
        groupable={{
          collapsible: true,
          expandedKeys,
          onExpand: setExpandedKeys,
          label: (name) => (
            <button type="button" aria-expanded={expandedKeys.includes(name)}>{name}</button>
          ),
        }}
        shortcutKeys={{ items: ["Alt", "number"] }}
        menu={menu}
      />
      {waiting !== undefined && (
        <div className="uw-session-waiting" role="status">
          <Typography.Text type="warning">等待工具确认</Typography.Text>
          <Button size="small" danger icon={<StopOutlined />} aria-label="打断当前轮"
            onClick={() => void window.uwork.chat.interrupt(waiting.session_id, waiting.agent_id)}>
            停止
          </Button>
        </div>
      )}
    </div>
  );
}
