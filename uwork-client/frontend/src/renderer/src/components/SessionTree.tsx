import { EllipsisOutlined, PlusOutlined, StopOutlined } from "@ant-design/icons";
import { Conversations } from "@ant-design/x";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Drawer, Input, Modal, Typography, message } from "antd";
import { useState, type ComponentProps, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { detailOf, type SidebarSessionView, type SidebarSpaceView } from "../api";
import { useChatDraft } from "../useChatDraft";
import { CreateWorkspaceModal } from "./CreateWorkspaceModal";
import { FolderPanel } from "../pages/settings/FolderPanel";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { useAuthStore } from "../authStore";
import { useSidebarSessions } from "../queries/identity";
import { SessionDetails } from "./SessionDetails";
import { sessionStatusClass } from "./sessionStatus";
import { IconChevronDown, IconChevronRight } from "./ui/ChevronIcon";
import { SpaceMetaDialog } from "./SpaceMetaDialog";

type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };
type ConversationItems = NonNullable<ComponentProps<typeof Conversations>["items"]>;

const EMPTY_VIEW: SidebarView = { by_session: [], spaces: [] };

export function invalidateSidebar(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "account" && query.queryKey[2] === "sidebar" });
}

function sessionLabel(session: SidebarSessionView): string {
  return session.name === "" ? "未命名会话" : session.name;
}

function allSessions(view: SidebarView): SidebarSessionView[] {
  return [...view.by_session, ...view.spaces.flatMap((space) => space.sessions)];
}

export function SessionTree({ collapsed }: { collapsed: boolean }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const startDraft = useChatDraft();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const [expandedKeys, setExpandedKeys] = useState(["按会话", "自定义空间"]);
  const [renamingSpaceId, setRenamingSpaceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [metaSpace, setMetaSpace] = useState<SidebarSpaceView | null>(null);
  const [folderSpace, setFolderSpace] = useState<SidebarSpaceView | null>(null);
  const [archiveSpaceTarget, setArchiveSpaceTarget] = useState<SidebarSpaceView | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { data, isPending, error, refetch } = useSidebarSessions();
  const migrate = useMutation({
    mutationFn: (input: { sessionId: string; target: string }) =>
      window.uwork.workspace.migrate(input.sessionId, input.target),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("会话已迁移");
        invalidateSidebar(queryClient);
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: (cause) => message.error(`迁移失败：${String(cause)}`),
  });
  const renameSpace = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      window.uwork.workspace.update(input.id, { name: input.name }),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("工作空间已重命名");
        setRenamingSpaceId(null);
        invalidateSidebar(queryClient);
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("工作空间重命名失败，请重试"),
  });
  const invalidateSpaces = () => {
    invalidateSidebar(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["account", accountId, "workspaces"] });
  };
  const archiveSpace = useMutation({
    mutationFn: (spaceId: string) => window.uwork.workspace.archive(spaceId),
    onSuccess: (outcome) => {
      if (outcome.status === 200) {
        message.success("工作空间已归档");
        invalidateSpaces();
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("工作空间归档失败，请重试"),
  });
  const archiveSession = useMutation({
    mutationFn: (sessionId: string) => window.uwork.workspace.archiveSession(sessionId),
    onSuccess: (outcome) => {
      if (outcome.status === 204) {
        message.success("会话已归档");
        invalidateSpaces();
      } else {
        message.error(detailOf(outcome));
      }
    },
    onError: () => message.error("会话归档失败，请重试"),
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
      void startDraft({ spaceId: key.slice(6) });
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
    icon: <span className="uw-row-icon-slot" aria-hidden="true" />,
    "aria-current": session.session_id === currentSession ? "true" : undefined,
    label: (
      <span className="uw-session-label">
        {/* 行容器不再携带 role=button（A4）：激活走原生按钮，详情浮层与菜单按钮保持独立交互 */}
        <button
          type="button"
          className="uw-session-activate"
          aria-label={sessionLabel(session)}
          aria-current={session.session_id === currentSession ? "true" : undefined}
          onClick={() => activate(session.session_id)}
        >
          <SessionDetails session={session} spaceName={view.spaces.find((space) =>
            space.sessions.some((item) => item.session_id === session.session_id))?.name}>
            <span className="uw-session-name">{sessionLabel(session)}</span>
          </SessionDetails>
        </button>
        {session.status !== "idle" && <span className={sessionStatusClass(session.status)} aria-hidden="true" />}
      </span>
    ),
  });

  const items: ConversationItems = view.by_session.map((session) => sessionItem(session, "按会话"));
  if (view.spaces.length > 0) {
    for (const space of view.spaces) {
      const key = `space:${space.space_id}`;
      items.push({
        key, group: "自定义空间", icon: <WorkspaceIcon icon={space.icon} color={space.color} />,
        label: renamingSpaceId === space.space_id ? (
          <Input
            autoFocus
            size="small"
            className="uw-space-rename"
            aria-label="空间重命名输入"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onBlur={() => setRenamingSpaceId(null)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                event.preventDefault();
                if (renameValue.trim() !== "") {
                  renameSpace.mutate({ id: space.space_id, name: renameValue.trim() });
                }
              }
              if (event.key === "Escape") setRenamingSpaceId(null);
            }}
          />
        ) : (
          <span className="uw-space-node-label">
            <button
              type="button"
              className="uw-session-activate"
              aria-label={`进入工作空间 ${space.name}`}
              onClick={() => activate(key)}
            >
              <span className="uw-space-node-name">{space.name}</span>
            </button>
            <span className="uw-space-node-count">{space.sessions.length}</span>
          </span>
        ),
      });
      for (const session of space.sessions) items.push(sessionItem(session, "自定义空间"));
    }
  }

  const menu = (conversation: { key: string }) => {
    if (conversation.key.startsWith("space:")) {
      const space = view.spaces.find((item) => `space:${item.space_id}` === conversation.key);
      if (space === undefined) return { items: [] };
      return {
        items: [
          {
            key: "rename",
            label: "重命名",
            onClick: () => {
              setRenamingSpaceId(space.space_id);
              setRenameValue(space.name);
            },
          },
          { key: "meta", label: "图标与颜色", onClick: () => setMetaSpace(space) },
          { key: "folders", label: "文件夹", onClick: () => setFolderSpace(space) },
          {
            key: "archive",
            label: "归档",
            onClick: () => setArchiveSpaceTarget(space),
          },
        ],
        trigger: (
          <Button size="small" type="text" className="uw-row-menu" icon={<EllipsisOutlined />}
            aria-label={`空间操作 ${space.name}`} />
        ),
      };
    }
    const session = allSessions(view).find((item) => item.session_id === conversation.key);
    if (session === undefined) return { items: [] };
    const currentSpace = currentSpaceOf(session.session_id);
    const busyReason = session.status === "running" ? "会话运行中，不能迁移" : "等待工具确认，不能迁移";
    return {
      items: [
        { key: "archive", label: "归档", onClick: () => archiveSession.mutate(session.session_id) },
        ...view.spaces.map((space) => ({
          key: space.space_id,
          label: `迁移到 ${space.name}`,
          disabled: session.status !== "idle" || currentSpace === space.space_id,
          title: session.status !== "idle" ? busyReason : currentSpace === space.space_id ? "已在该空间" : undefined,
          onClick: () => migrate.mutate({ sessionId: session.session_id, target: space.space_id }),
        })),
      ],
      trigger: (
        <Button size="small" type="text" className="uw-row-menu" icon={<EllipsisOutlined />}
          aria-label={`会话操作 ${sessionLabel(session)}`} />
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
            <div className="uw-conversation-group-head">
              <button type="button" aria-expanded={expandedKeys.includes(name)}>
                {expandedKeys.includes(name) ? <IconChevronDown /> : <IconChevronRight />}
                <span>{name}</span>
              </button>
              {name === "自定义空间" && (
                <button
                  type="button"
                  className="uw-conversation-group-add"
                  aria-label="新建工作空间"
                  onClick={(event) => {
                    event.stopPropagation();
                    setCreateOpen(true);
                  }}
                >
                  <PlusOutlined aria-hidden />
                </button>
              )}
            </div>
          ),
        }}
        shortcutKeys={{ items: ["Alt", "number"] }}
        menu={menu}
        styles={{ item: { height: 32, minHeight: 32, paddingInlineStart: 12 } }}
        classNames={{ group: "uw-session-group" }}
      />
      <SpaceMetaDialog
        open={metaSpace !== null}
        space={metaSpace}
        onClose={() => setMetaSpace(null)}
        onSaved={invalidateSpaces}
      />
      <Modal
        open={archiveSpaceTarget !== null}
        title="归档工作空间"
        okText="归档"
        cancelText="取消"
        confirmLoading={archiveSpace.isPending}
        onOk={async () => {
          if (archiveSpaceTarget === null) return;
          await archiveSpace.mutateAsync(archiveSpaceTarget.space_id);
          setArchiveSpaceTarget(null);
        }}
        onCancel={() => setArchiveSpaceTarget(null)}
        destroyOnHidden
      >
        只归档空间，不删除磁盘文件。
      </Modal>
      <Drawer
        open={folderSpace !== null}
        title={folderSpace === null ? "文件夹" : `文件夹 · ${folderSpace.name}`}
        size={480}
        onClose={() => setFolderSpace(null)}
        destroyOnHidden
      >
        {folderSpace !== null && <FolderPanel space={{ id: folderSpace.space_id, name: folderSpace.name }} />}
      </Drawer>
      <CreateWorkspaceModal
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          invalidateSpaces();
        }}
      />
      {items.length === 0 && <div className="uw-tree-empty">暂无会话，点「新会话」开始</div>}
      {waiting !== undefined && (
        <div className="uw-session-waiting" role="status">
          <Typography.Text type="warning">等待工具确认</Typography.Text>
          <Button size="small" icon={<StopOutlined />} aria-label="打断当前轮"
            onClick={() => void window.uwork.chat.interrupt(waiting.session_id, waiting.agent_id)}>
            停止
          </Button>
        </div>
      )}
    </div>
  );
}
