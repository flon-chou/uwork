import { EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import { Conversations } from "@ant-design/x";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Modal, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { detailOf, type SidebarSessionView, type SidebarSpaceView } from "../api";
import { onShortcut, registerCommandAvailability } from "../shortcuts";
import { deleteBlockLabel, deleteBlockedMessage } from "../copy/errors";
import { KB_COPY } from "../copy/knowledge";
import { SPACE_GROUP_EMPTY_TEXT, SPACE_GROUP_IDS, SPACE_GROUP_LABELS, sessionStatusLabel } from "../copy/labels";
import { CreateWorkspaceModal } from "./CreateWorkspaceModal";
import { FolderPanel } from "../pages/settings/FolderPanel";
import { KbBindingPanel } from "../pages/settings/KbBindingPanel";
import { SessionKbDialog } from "./SessionKbDialog";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { useAuthStore } from "../authStore";
import { useSidebarSessions } from "../queries/identity";
import { RenameSessionModal } from "./RenameSessionModal";
import { SessionDetails } from "./SessionDetails";
import { SessionStatusMarker } from "./SessionStatusMarker";
import { rowStatusMarker } from "./sessionStatus";
import { IconChevronDown, IconChevronRight } from "./ui/ChevronIcon";
import { IconNewTask } from "./ui/NewTaskIcon";
import { SpaceMetaDialog } from "./SpaceMetaDialog";

type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };
type ConversationItems = NonNullable<ComponentProps<typeof Conversations>["items"]>;

const EMPTY_VIEW: SidebarView = { by_session: [], spaces: [] };
/** 侧栏长列表默认只露出前几行（工作空间行、空间内任务、最近任务同口径）；
    超出的默认收起，点「更多」每次多展开若干行，点「收起」回到默认行数（2026-12-26 用户裁定） */
const DEFAULT_VISIBLE_ROWS = 5;
const EXPAND_STEP_ROWS = 5;
/** Conversations 的“无选中项”：空串不会匹配任何条目 key，同时保持 activeKey 受控 */
const NO_ACTIVE_KEY = "";
/** 官方分组只从 items 派生：空分组挂隐藏锚点，保住分组标题（空态提示/新建入口）渲染 */
function groupAnchor(group: string): ConversationItems[number] {
  return {
    key: `__${group}_group_anchor__`,
    group,
    className: "uw-group-anchor",
    disabled: true,
    "aria-hidden": true,
    label: null,
  };
}

function emptyGroupText(name: string, view: SidebarView): string | null {
  const isEmpty = name === SPACE_GROUP_IDS.workspaces
    ? view.spaces.length === 0
    : name === SPACE_GROUP_IDS.recentTasks
      ? view.by_session.length === 0
      : false;
  return isEmpty ? SPACE_GROUP_EMPTY_TEXT[name] ?? null : null;
}

export function invalidateSidebar(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] === "account" && query.queryKey[2] === "sidebar" });
}

function sessionLabel(session: SidebarSessionView): string {
  return session.name === "" ? "未命名会话" : session.name;
}

/** 状态经激活按钮的可访问名暴露（槽内图形 aria-hidden，不增加视觉文案）。 */
function sessionAccessibleName(session: SidebarSessionView): string {
  const name = sessionLabel(session);
  const marker = rowStatusMarker(session);
  if (marker === "spinner") {
    return `${name}，${sessionStatusLabel(session.status === "sending" ? "sending" : "running")}`;
  }
  if (marker === "waiting") return `${name}，等待确认`;
  if (marker === "completed") return `${name}，有新结果：已完成`;
  if (marker === "failed") return `${name}，有新结果：失败或中断`;
  return name;
}

function rowMarkerOf(session: SidebarSessionView): ReactNode {
  const marker = rowStatusMarker(session);
  if (marker === null) return null;
  return <SessionStatusMarker marker={marker} />;
}

function allSessions(view: SidebarView): SidebarSessionView[] {
  return [...view.by_session, ...view.spaces.flatMap((space) => space.sessions)];
}

/** 侧栏当前实际露出的任务顺序（工作空间子任务在前、最近任务在后）；
    快捷键 task.select.N 与渲染同口径，只落在露出的任务上（client-infra §快捷键） */
function visibleSessions(view: SidebarView, options: {
  visibleSpaceCount: number;
  visibleRecentCount: number;
  visibleSpaceSessionCounts: Record<string, number>;
  collapsedSpaceIds: string[];
}): SidebarSessionView[] {
  const rows: SidebarSessionView[] = [];
  for (const space of view.spaces.slice(0, options.visibleSpaceCount)) {
    if (options.collapsedSpaceIds.includes(space.space_id)) continue;
    const limit = options.visibleSpaceSessionCounts[space.space_id] ?? DEFAULT_VISIBLE_ROWS;
    rows.push(...space.sessions.slice(0, limit));
  }
  rows.push(...view.by_session.slice(0, options.visibleRecentCount));
  return rows;
}

export function SessionTree({ collapsed }: { collapsed: boolean }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // 新会话＝导航到草稿视图并经 router state 携带 spaceId（工作空间行选中态沿用）；草稿由 /chat 自持（§6.2）
  const startDraft = useCallback((options?: { spaceId?: string }) => {
    navigate("/chat", {
      state: {
        newDraft: true,
        ...(options?.spaceId !== undefined ? { spaceId: options.spaceId } : {}),
      },
    });
  }, [navigate]);
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  // 分组顺序：工作空间在上、最近任务在下（2026-11-29 用户裁定）
  const [expandedKeys, setExpandedKeys] = useState<string[]>([SPACE_GROUP_IDS.workspaces, SPACE_GROUP_IDS.recentTasks]);
  // 工作空间级折叠：官方 Conversations.groupable 只支持单层分组，这里按展开状态过滤条目；默认全部展开
  const [collapsedSpaceIds, setCollapsedSpaceIds] = useState<string[]>([]);
  // 长列表默认收起：工作空间行数、空间内任务数、最近任务数各自记已展开行数
  const [visibleSpaceCount, setVisibleSpaceCount] = useState(DEFAULT_VISIBLE_ROWS);
  const [visibleRecentCount, setVisibleRecentCount] = useState(DEFAULT_VISIBLE_ROWS);
  const [visibleSpaceSessionCounts, setVisibleSpaceSessionCounts] = useState<Record<string, number>>({});
  const [renamingSpaceId, setRenamingSpaceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [metaSpace, setMetaSpace] = useState<SidebarSpaceView | null>(null);
  const [folderSpace, setFolderSpace] = useState<SidebarSpaceView | null>(null);
  const [kbSpace, setKbSpace] = useState<SidebarSpaceView | null>(null);
  const [kbSession, setKbSession] = useState<SidebarSessionView | null>(null);
  const [archiveSpaceTarget, setArchiveSpaceTarget] = useState<SidebarSpaceView | null>(null);
  const [archiveSessionTarget, setArchiveSessionTarget] = useState<SidebarSessionView | null>(null);
  const [deleteSpaceTarget, setDeleteSpaceTarget] = useState<SidebarSpaceView | null>(null);
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<SidebarSessionView | null>(null);
  const [renameSessionTarget, setRenameSessionTarget] = useState<SidebarSessionView | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const { data, isPending, error, refetch } = useSidebarSessions();
  // 当前打开会话与草稿归属空间（供删除善后路由；先于 mutation 钩子求值）
  const currentSession = /^\/chat\/([^/]+)\/([^/]+)/.exec(location.pathname)?.[1] ?? null;
  const draftSpaceId = location.pathname === "/chat"
    ? (location.state as { spaceId?: string } | null)?.spaceId ?? null
    : null;
  const shortcutView = data ?? EMPTY_VIEW;
  const shortcutVisibleSessions = useMemo(() => visibleSessions(shortcutView, {
    visibleSpaceCount,
    visibleRecentCount,
    visibleSpaceSessionCounts,
    collapsedSpaceIds,
  }), [shortcutView, visibleSpaceCount, visibleRecentCount, visibleSpaceSessionCounts, collapsedSpaceIds]);
  const visibleSessionsRef = useRef(shortcutVisibleSessions);
  visibleSessionsRef.current = shortcutVisibleSessions;
  useEffect(() => {
    const releases: (() => void)[] = [];
    for (let index = 1; index <= 9; index += 1) {
      releases.push(registerCommandAvailability(
        `task.select.${index}`,
        () => visibleSessionsRef.current.length >= index,
      ));
    }
    const offCommand = onShortcut((commandId) => {
      const match = /^task\.select\.([1-9])$/.exec(commandId);
      if (match === null) return;
      const target = visibleSessionsRef.current[Number(match[1]) - 1];
      if (target === undefined) return;
      navigate(`/chat/${target.session_id}/${target.agent_id}`);
    });
    return () => {
      for (const release of releases) release();
      offCommand();
    };
  }, [navigate]);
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
  // —— 永久删除（T18；§14.6 界面善后）：204 成功后刷新侧栏/归档清单；本地置灰只是投影，
  // 最终资格裁决在删除端点（blocked→409 extra.reason，可重试失败→503）。 ——
  const invalidateAfterDelete = () => {
    invalidateSidebar(queryClient);
    void queryClient.invalidateQueries({ queryKey: ["account", accountId, "workspaces"] });
    void queryClient.invalidateQueries({ queryKey: ["account", accountId, "workspace"] });
  };
  const deleteSession = useMutation({
    mutationFn: (sessionId: string) => window.uwork.workspace.deleteSession(sessionId),
    onSuccess: (outcome, sessionId) => {
      if (outcome.status === 204) {
        message.success("任务已永久删除");
        invalidateAfterDelete();
        // 删除当前打开任务：交 ChatWorkspace 走同一套清场（abort/关 relay/清 store/释放 owner）
        if (sessionId === currentSession) {
          navigate("/chat", { state: { releaseSessionId: sessionId } });
        }
      } else {
        message.error(deleteBlockedMessage(outcome));
      }
    },
    onError: () => message.error("任务删除失败，请重试"),
  });
  const deleteSpace = useMutation({
    mutationFn: (spaceId: string) => window.uwork.workspace.deleteSpace(spaceId),
    onSuccess: (outcome, spaceId) => {
      if (outcome.status === 204) {
        message.success("工作空间已永久删除");
        invalidateAfterDelete();
        // 删除草稿所在空间：清空草稿 owner 与附件（pending 守卫在 hook 内）
        if (draftSpaceId === spaceId) {
          navigate("/chat", { state: { releaseSpaceId: spaceId } });
        }
      } else {
        message.error(deleteBlockedMessage(outcome));
      }
    },
    onError: () => message.error("工作空间删除失败，请重试"),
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

  // 行点击经官方 onActiveChange 汇到这里（点击与 Alt+数字快捷键；组件无方向键导航路径）
  const activate = (key: string) => {
    // 「更多/收起」行不承担激活（交互在标签内的原生按钮上）
    if (key.startsWith("more:")) return;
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
          aria-label={sessionAccessibleName(session)}
          aria-current={session.session_id === currentSession ? "true" : undefined}
          title={sessionLabel(session)}
          onClick={() => activate(session.session_id)}
        >
          <SessionDetails session={session} spaceName={view.spaces.find((space) =>
            space.sessions.some((item) => item.session_id === session.session_id))?.name}>
            <span className="uw-session-name">{sessionLabel(session)}</span>
          </SessionDetails>
        </button>
        {/* 行尾槽位承载状态：与「···」菜单钮同位互斥（显隐规则见 shell.css） */}
        <span className="uw-row-affordance" aria-hidden="true">
          {rowMarkerOf(session)}
        </span>
      </span>
    ),
  });

  // 「更多/收起」行：条目本身不承担交互（点击会落到行激活），交互在标签内的原生按钮上
  const moreRow = (options: {
    key: string;
    group: string;
    withIconSlot: boolean;
    canExpand: boolean;
    expanded: boolean;
    expandLabel: string;
    collapseLabel: string;
    onExpand: () => void;
    onCollapse: () => void;
  }): ConversationItems[number] => ({
    key: options.key,
    group: options.group,
    className: "uw-tree-more-row",
    icon: options.withIconSlot ? <span className="uw-row-icon-slot" aria-hidden="true" /> : undefined,
    label: (
      <span className="uw-tree-more">
        {options.canExpand && (
          <button
            type="button"
            className="uw-tree-more-btn"
            aria-label={options.expandLabel}
            onClick={(event) => { event.stopPropagation(); options.onExpand(); }}
          >
            更多
          </button>
        )}
        {options.expanded && (
          <button
            type="button"
            className="uw-tree-more-btn"
            aria-label={options.collapseLabel}
            onClick={(event) => { event.stopPropagation(); options.onCollapse(); }}
          >
            收起
          </button>
        )}
      </span>
    ),
  });

  const items: ConversationItems = [];
  // 工作空间行本身也按默认行数收起：超出部分经「更多/收起」按需展开
  const visibleSpaces = view.spaces.slice(0, visibleSpaceCount);
  if (visibleSpaces.length > 0) {
    for (const space of visibleSpaces) {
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
                startDraft({ spaceId: space.space_id });
              }}
            >
              <IconNewTask />
            </button>
          </span>
        ),
      });
      if (!spaceCollapsed) {
        // 空间内任务同样默认只露出前几行：超出的经「更多/收起」按需展开
        const sessionLimit = visibleSpaceSessionCounts[space.space_id] ?? DEFAULT_VISIBLE_ROWS;
        for (const session of space.sessions.slice(0, sessionLimit)) {
          items.push(sessionItem(session, SPACE_GROUP_IDS.workspaces, true));
        }
        if (space.sessions.length > DEFAULT_VISIBLE_ROWS) {
          items.push(moreRow({
            key: `more:space:${space.space_id}`,
            group: SPACE_GROUP_IDS.workspaces,
            withIconSlot: true,
            canExpand: sessionLimit < space.sessions.length,
            expanded: sessionLimit > DEFAULT_VISIBLE_ROWS,
            expandLabel: `展开更多${space.name}的任务`,
            collapseLabel: `收起${space.name}的任务`,
            onExpand: () => setVisibleSpaceSessionCounts((current) => ({
              ...current,
              [space.space_id]: Math.min(sessionLimit + EXPAND_STEP_ROWS, space.sessions.length),
            })),
            onCollapse: () => setVisibleSpaceSessionCounts((current) => ({
              ...current,
              [space.space_id]: DEFAULT_VISIBLE_ROWS,
            })),
          }));
        }
      }
    }
    if (view.spaces.length > visibleSpaceCount) {
      items.push(moreRow({
        key: "more:spaces",
        group: SPACE_GROUP_IDS.workspaces,
        withIconSlot: true,
        canExpand: visibleSpaceCount < view.spaces.length,
        expanded: visibleSpaceCount > DEFAULT_VISIBLE_ROWS,
        expandLabel: "展开更多工作空间",
        collapseLabel: "收起工作空间",
        onExpand: () => setVisibleSpaceCount((current) => Math.min(current + EXPAND_STEP_ROWS, view.spaces.length)),
        onCollapse: () => setVisibleSpaceCount(DEFAULT_VISIBLE_ROWS),
      }));
    }
  } else {
    items.push(groupAnchor(SPACE_GROUP_IDS.workspaces));
  }
  // 「最近任务」默认只露出前几行：超出的经「更多/收起」按需展开
  const visibleRecentSessions = view.by_session.slice(0, visibleRecentCount);
  if (view.by_session.length === 0) {
    items.push(groupAnchor(SPACE_GROUP_IDS.recentTasks));
  } else {
    items.push(...visibleRecentSessions.map((session) => sessionItem(session, SPACE_GROUP_IDS.recentTasks)));
    if (view.by_session.length > DEFAULT_VISIBLE_ROWS) {
      items.push(moreRow({
        key: "more:recent",
        group: SPACE_GROUP_IDS.recentTasks,
        withIconSlot: false,
        canExpand: visibleRecentCount < view.by_session.length,
        expanded: visibleRecentCount > DEFAULT_VISIBLE_ROWS,
        expandLabel: "展开更多最近任务",
        collapseLabel: "收起最近任务",
        onExpand: () => setVisibleRecentCount((current) => Math.min(current + EXPAND_STEP_ROWS, view.by_session.length)),
        onCollapse: () => setVisibleRecentCount(DEFAULT_VISIBLE_ROWS),
      }));
    }
  }

  const menu = (conversation: { key: string }) => {
    // 「更多/收起」行不是会话，不给行尾「···」菜单
    if (conversation.key.startsWith("more:")) return undefined;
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
          { key: "kbs", label: "知识库", onClick: () => setKbSpace(space) },
          // 破坏性操作用危险项（红色）与普通操作区分；「删除」排「归档」后（T18）。
          // 组织空间/默认空间不在侧栏投影（composeSidebar 只收 normal 活跃空间），天然无删除入口
          { key: "archive", label: "归档", danger: true, onClick: () => setArchiveSpaceTarget(space) },
          { key: "delete", label: "删除", danger: true, onClick: () => setDeleteSpaceTarget(space) },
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
    // 本地 delete_block_reason 非空＝入口置灰并显示原因（in_flight/editing/settling；§14.6）
    const blockReason = session.delete_block_reason ?? null;
    return {
      items: [
        { key: "rename", label: "重命名", onClick: () => setRenameSessionTarget(session) },
        { key: "kbs", label: "挂接知识库", onClick: () => setKbSession(session) },
        { key: "archive", label: "归档", danger: true, onClick: () => setArchiveSessionTarget(session) },
        {
          key: "delete",
          label: blockReason !== null ? `删除（${deleteBlockLabel(blockReason)}）` : "删除",
          danger: true,
          disabled: blockReason !== null,
          onClick: () => setDeleteSessionTarget(session),
        },
      ],
      trigger: (
        <Button size="small" type="text" className="uw-row-menu" icon={<EllipsisOutlined />}
          aria-label={`会话操作 ${sessionLabel(session)}`} />
      ),
    };
  };

  const toggleGroup = (name: string) => {
    setExpandedKeys((current) => current.includes(name)
      ? current.filter((key) => key !== name)
      : [...current, name]);
  };

  // toggleSelf：空分组内自行切换展开并阻止冒泡（避免点击提示文案也触发折叠）；正常分组沿用官方标题冒泡
  const groupHead = (name: string, toggleSelf: boolean) => {
    const expanded = expandedKeys.includes(name);
    return (
      <div className="uw-conversation-group-head">
        {/* 折叠箭头置于分组文字之后，默认隐藏、hover/focus-within 显示（S2）；aria-expanded 与键盘切换保留 */}
        <button
          type="button"
          aria-expanded={expanded}
          onClick={toggleSelf
            ? (event) => {
              event.stopPropagation();
              toggleGroup(name);
            }
            : undefined}
        >
          <span>{SPACE_GROUP_LABELS[name] ?? name}</span>
          {expanded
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
    );
  };

  const groupLabel = (name: string) => {
    const emptyText = emptyGroupText(name, view);
    if (emptyText === null) return groupHead(name, false);
    return (
      <div className="uw-group-empty" onClick={(event) => event.stopPropagation()}>
        {groupHead(name, true)}
        {expandedKeys.includes(name) && <div className="uw-group-empty-note">{emptyText}</div>}
      </div>
    );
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
          label: groupLabel,
        }}
        menu={menu}
        styles={{ item: { height: 28, minHeight: 28, paddingInlineStart: "var(--uw-sidebar-row-inline)", paddingInlineEnd: "var(--uw-sidebar-row-inline)" } }}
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
      <Modal
        open={archiveSessionTarget !== null}
        title="归档任务"
        okText="归档"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={archiveSession.isPending}
        onOk={async () => {
          if (archiveSessionTarget === null) return;
          await archiveSession.mutateAsync(archiveSessionTarget.session_id);
          setArchiveSessionTarget(null);
        }}
        onCancel={() => setArchiveSessionTarget(null)}
        destroyOnHidden
      >
        只归档任务，不删除对话记录，可在「设置 → 归档」中恢复。
      </Modal>
      <Modal
        open={deleteSpaceTarget !== null}
        title="永久删除工作空间"
        okText="永久删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={deleteSpace.isPending}
        onOk={async () => {
          if (deleteSpaceTarget === null) return;
          await deleteSpace.mutateAsync(deleteSpaceTarget.space_id);
          setDeleteSpaceTarget(null);
        }}
        onCancel={() => setDeleteSpaceTarget(null)}
        destroyOnHidden
      >
        {/* 普通危险确认：不输入空间名称；文案含任务数、记忆清理、知识库解绑与磁盘边界（§14.6） */}
        <p>将永久删除该空间及其中 {deleteSpaceTarget?.session_count ?? deleteSpaceTarget?.sessions.length ?? 0} 个任务，删除后不可恢复。</p>
        <p>空间的记忆目录会一并清理；将解除该空间与知识库的绑定，且不删除知识库本体与文档；用户磁盘文件不会被删除。</p>
      </Modal>
      <Modal
        open={deleteSessionTarget !== null}
        title="永久删除任务"
        okText="永久删除"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        cancelButtonProps={{ autoFocus: true }}
        confirmLoading={deleteSession.isPending}
        onOk={async () => {
          if (deleteSessionTarget === null) return;
          await deleteSession.mutateAsync(deleteSessionTarget.session_id);
          setDeleteSessionTarget(null);
        }}
        onCancel={() => setDeleteSessionTarget(null)}
        destroyOnHidden
      >
        将永久删除该任务「{deleteSessionTarget === null ? "" : sessionLabel(deleteSessionTarget)}」及全部对话记录，且不可恢复。
      </Modal>
      <Modal
        open={folderSpace !== null}
        title={folderSpace === null ? "文件夹" : `文件夹 · ${folderSpace.name}`}
        width={520}
        centered
        onCancel={() => setFolderSpace(null)}
        destroyOnHidden
        footer={<Button onClick={() => setFolderSpace(null)}>关闭</Button>}
      >
        {folderSpace !== null && <FolderPanel space={{ id: folderSpace.space_id, name: folderSpace.name }} />}
      </Modal>
      <Modal
        open={kbSpace !== null}
        title={kbSpace === null ? KB_COPY.title : KB_COPY.bindKbTitle(kbSpace.name)}
        width={520}
        centered
        onCancel={() => setKbSpace(null)}
        destroyOnHidden
        className="uw-kb-bind-modal"
        footer={<Button onClick={() => setKbSpace(null)}>{KB_COPY.close}</Button>}
      >
        {kbSpace !== null && <KbBindingPanel space={{ id: kbSpace.space_id, name: kbSpace.name }} />}
      </Modal>
      <SessionKbDialog
        open={kbSession !== null}
        sessionId={kbSession?.session_id ?? null}
        sessionName={kbSession === null ? "" : sessionLabel(kbSession)}
        onClose={() => setKbSession(null)}
      />
      <RenameSessionModal
        open={renameSessionTarget !== null}
        sessionId={renameSessionTarget?.session_id ?? null}
        initialName={renameSessionTarget === null ? "" : sessionLabel(renameSessionTarget)}
        onClose={() => setRenameSessionTarget(null)}
        onRenamed={() => {
          setRenameSessionTarget(null);
          void invalidateSidebar(queryClient);
        }}
      />
      <CreateWorkspaceModal
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          invalidateSpaces();
        }}
      />
    </div>
  );
}
