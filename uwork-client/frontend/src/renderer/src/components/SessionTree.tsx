import { EllipsisOutlined, PlusOutlined, StopOutlined } from "@ant-design/icons";
import { Conversations } from "@ant-design/x";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Drawer, Input, Modal, Typography, message } from "antd";
import { useState, type ComponentProps, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { detailOf, type SidebarSessionView, type SidebarSpaceView } from "../api";
import { SPACE_GROUP_IDS, SPACE_GROUP_LABELS } from "../copy/labels";
import { useChatDraft } from "../useChatDraft";
import { CreateWorkspaceModal } from "./CreateWorkspaceModal";
import { FolderPanel } from "../pages/settings/FolderPanel";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { useAuthStore } from "../authStore";
import { useSidebarSessions } from "../queries/identity";
import { SessionDetails } from "./SessionDetails";
import { sessionStatusClass } from "./sessionStatus";
import { IconChevronDown, IconChevronRight } from "./ui/ChevronIcon";
import { IconNewTask } from "./ui/NewTaskIcon";
import { SpaceMetaDialog } from "./SpaceMetaDialog";

type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };
type ConversationItems = NonNullable<ComponentProps<typeof Conversations>["items"]>;

const EMPTY_VIEW: SidebarView = { by_session: [], spaces: [] };
/** Conversations 的“无选中项”：空串不会匹配任何条目 key，同时保持 activeKey 受控 */
const NO_ACTIVE_KEY = "";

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
  // 分组顺序：工作空间在上、最近任务在下（2026-11-29 用户裁定）
  const [expandedKeys, setExpandedKeys] = useState<string[]>([SPACE_GROUP_IDS.workspaces, SPACE_GROUP_IDS.recentTasks]);
  // 工作空间级折叠：官方 Conversations.groupable 只支持单层分组，这里按展开状态过滤条目；默认全部展开
  const [collapsedSpaceIds, setCollapsedSpaceIds] = useState<string[]>([]);
  const [renamingSpaceId, setRenamingSpaceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [metaSpace, setMetaSpace] = useState<SidebarSpaceView | null>(null);
  const [folderSpace, setFolderSpace] = useState<SidebarSpaceView | null>(null);
  const [archiveSpaceTarget, setArchiveSpaceTarget] = useState<SidebarSpaceView | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { data, isPending, error, refetch } = useSidebarSessions();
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
  // 新会话草稿经 router state 携带 spaceId（见 useChatDraft）：草稿所在的工作空间行呈选中态
  const draftSpaceId = location.pathname === "/chat"
    ? (location.state as { spaceId?: string } | null)?.spaceId ?? null
    : null;
  const waiting = allSessions(view).find((session) =>
    session.session_id === currentSession && session.status === "awaiting_confirmation");

  // 行点击经官方 onActiveChange 汇到这里（点击与 Alt+数字快捷键；组件无方向键导航路径）
  const activate = (key: string) => {
    if (key.startsWith("space:")) {
      // 点击工作空间行＝切换展开/收起；进入该空间新建任务走行尾新建钮
      const spaceId = key.slice(6);
      setCollapsedSpaceIds((current) => current.includes(spaceId)
        ? current.filter((id) => id !== spaceId)
        : [...current, spaceId]);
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
  // withIconSlot：「最近任务」会话不留图标位，标题与分组名同线；工作空间子会话留图标位，标题与工作空间名同线
  const sessionItem = (session: SidebarSessionView, group: string, withIconSlot = false): ConversationItems[number] => ({
    key: session.session_id,
    group,
    icon: withIconSlot ? <span className="uw-row-icon-slot" aria-hidden="true" /> : undefined,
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
        {/* 行尾槽位承载状态点：与「···」菜单钮同位互斥（S5），显隐规则见 shell.css */}
        <span className="uw-row-affordance" aria-hidden="true">
          {session.status !== "idle" && <span className={sessionStatusClass(session.status)} />}
        </span>
      </span>
    ),
  });

  const items: ConversationItems = [];
  if (view.spaces.length > 0) {
    for (const space of view.spaces) {
      const key = `space:${space.space_id}`;
      const spaceCollapsed = collapsedSpaceIds.includes(space.space_id);
      items.push({
        key,
        group: SPACE_GROUP_IDS.workspaces,
        // 逐项 className 为官方条目能力：行尾「···」据此让出最右槽位给新建任务钮
        className: "uw-workspace-row",
        icon: <WorkspaceIcon icon={space.icon} color={space.color} />,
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
            {/* 点击整行（冒泡到官方行点击）切换展开/收起；键盘 Enter 同样经按钮 click 冒泡触发 */}
            <button
              type="button"
              className="uw-session-activate"
              aria-label={`工作空间 ${space.name}`}
              aria-expanded={space.sessions.length > 0 ? !spaceCollapsed : undefined}
            >
              <span className="uw-space-node-name">{space.name}</span>
            </button>
            {/* 新建任务：选中该工作空间并进入新会话草稿；阻止冒泡以免同时触发行切换 */}
            <button
              type="button"
              className="uw-space-new"
              aria-label={`在工作空间 ${space.name} 新建任务`}
              onClick={(event) => {
                event.stopPropagation();
                void startDraft({ spaceId: space.space_id });
              }}
            >
              <IconNewTask />
            </button>
          </span>
        ),
      });
      if (!spaceCollapsed) {
        for (const session of space.sessions) items.push(sessionItem(session, SPACE_GROUP_IDS.workspaces, true));
      }
    }
  }
  items.push(...view.by_session.map((session) => sessionItem(session, SPACE_GROUP_IDS.recentTasks)));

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
          // 破坏性操作用危险项（红色）与普通操作区分
          { key: "archive", label: "归档", danger: true, onClick: () => setArchiveSpaceTarget(space) },
        ],
        trigger: (
          <Button size="small" type="text" className="uw-row-menu" icon={<EllipsisOutlined />}
            aria-label={`空间操作 ${space.name}`} />
        ),
      };
    }
    const session = allSessions(view).find((item) => item.session_id === conversation.key);
    if (session === undefined) return { items: [] };
    // 「迁移到工作空间」已于 2026-11-29 用户裁定整链下线（界面入口、IPC 与内核端点一并移除）
    return {
      items: [
        { key: "archive", label: "归档", danger: true, onClick: () => archiveSession.mutate(session.session_id) },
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
        // 始终受控：无选中项时传空串而非 undefined——undefined 会让组件转入非受控，
        // 点击工作空间行（只切换展开）后把该行残留为选中态
        activeKey={currentSession ?? (draftSpaceId === null ? NO_ACTIVE_KEY : `space:${draftSpaceId}`)}
        onActiveChange={(key) => activate(key)}
        groupable={{
          collapsible: true,
          expandedKeys,
          onExpand: setExpandedKeys,
          label: (name) => (
            <div className="uw-conversation-group-head">
              {/* 折叠箭头置于分组文字之后，默认隐藏、hover/focus-within 显示（S2）；aria-expanded 与键盘切换保留 */}
              <button type="button" aria-expanded={expandedKeys.includes(name)}>
                <span>{SPACE_GROUP_LABELS[name] ?? name}</span>
                {expandedKeys.includes(name)
                  ? <IconChevronDown className="uw-group-toggle" />
                  : <IconChevronRight className="uw-group-toggle" />}
              </button>
              {name === SPACE_GROUP_IDS.workspaces && (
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
        styles={{ item: { height: 32, minHeight: 32, paddingInlineStart: "var(--uw-sidebar-row-inline)", paddingInlineEnd: "var(--uw-sidebar-row-inline)" } }}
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
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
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
      {items.length === 0 && <div className="uw-tree-empty">暂无会话，点「新建任务」开始</div>}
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
