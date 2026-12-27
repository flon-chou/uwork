/** 窗口级工作面停靠区状态（设计 §13.7；2026-12-05 Qoder 同款裁定）：与路由内容平级，
 *  供聊天页打开、App 右槽渲染；宽度为窗口级偏好，最小 420px。
 *
 * 顶层 tab 模型（无启动卡）：工作区 home（「工作区文件」＋文件树）／已开文件 tab／
 *  内置浏览器顶层 tab／子 Agent 成员标签（按成员官方 session_id 开独立标签）；各 tab
 *  悬停显关闭钮。缺省 home 激活、收起（启动不占右侧空间），经聊天顶栏开关或打开附件展开；
 *  关最后一个文件 tab 回 home，关尽顶层 tab 为空（「+」可重开）；路由变化 resetDock 回默认 home。
 * 子 Agent 成员标签：键 `subagent:<session_id>`，成员名仅作展示标题；点击卡片/监控成员行
 *  未解析到成员时用临时键 `subagent:name:<name>`（仅当前 Leader 内）显示「未找到」，团队
 *  详情到达后只按 role=created 同名唯一成员自动解析；切 Leader 会话/resetDock/团队消失清空。
 * 开合按任务记录记忆（setDockSession 上报当前任务，切换恢复各自开合、未记忆缺省收起），
 *  停靠区仅任务路由挂载（App 层门控，新建任务页与非任务页不渲染）；
 *  全屏（内容占满窗口宽、聊天列隐藏）与收起（dockHidden，保留已开文件与网页）。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AttachmentView } from "../api";

export const MIN_PANEL_WIDTH = 420;
const DEFAULT_PANEL_WIDTH = 520;
/** 拖宽上限口径（与 chat.css `.uw-dock-surface` max-width 同源）：窗口宽扣除侧栏 232、
 *  聊天卡最小宽 520 与卡缘 16，余量给停靠区且不低于 MIN_PANEL_WIDTH。 */
const SIDEBAR_WIDTH = 232;
const CHAT_MIN_WIDTH = 520;
const DOCK_GUTTER = 16;

function clampPanelWidth(requested: number, windowWidth: number): number {
  const ceiling = Math.max(MIN_PANEL_WIDTH,
    windowWidth - SIDEBAR_WIDTH - CHAT_MIN_WIDTH - DOCK_GUTTER);
  return Math.min(Math.max(MIN_PANEL_WIDTH, requested), ceiling);
}

/** 默认停靠宽度＝与聊天面板平分主内容区剩余宽度（窗口宽扣除侧栏与卡缘后取半）。 */
export function defaultPanelWidthOf(windowWidth: number): number {
  return clampPanelWidth(
    Math.floor((windowWidth - SIDEBAR_WIDTH - DOCK_GUTTER) / 2),
    windowWidth,
  );
}

const SUBAGENT_TAB_PREFIX = "subagent:";

/** 工作区面板内的一份已打开文档（附件、空间文件或知识库来源文档）。 */
export interface WorkspaceFileTab {
  key: string;
  source: "attachment" | "workspace" | "space" | "kb";
  attachmentId?: string;
  relPath?: string;
  kbId?: string;
  documentId?: string;
  name: string;
  mime: string;
  size: number;
}

/** 知识库来源文档打开目标（监控「来源」区点击：按文档标识开停靠区 tab，不弹窗）。 */
export interface KbDocTabTarget {
  kbId: string;
  documentId: string;
  filename: string;
}

/** 内置浏览器的网页 tab。 */
export interface BrowserPageTab {
  key: string;
  url: string;
  title: string;
}

/** 未解析标签的结构化归属证据：卡片工具调用身份＋团队 id/代际（不按名称猜跨团队归属）。 */
export interface SubAgentPendingEvidence {
  cardId: string;
  teamId: string | null;
  generation: number | null;
  resolvable: boolean;
}

/** 子 Agent 成员标签：sessionId 为空＝尚未解析到成员的临时标签（只显示未找到提示）。 */
export interface SubAgentTab {
  key: string;
  sessionId: string | null;
  name: string;
  pending: SubAgentPendingEvidence | null;
}

/** 团队详情成员（仅标签解析/清理所需安全字段；role 取官方 TeamMember.role）。 */
export interface SubAgentTabMember {
  session_id: string;
  name: string;
  role: "created" | "invited" | "";
}

export interface SubAgentTeamIdentity {
  id: string;
  members: SubAgentTabMember[];
}

/** 打开成员标签：带 sessionId 直接按成员身份开/激活；否则携带卡片证据开未解析标签。 */
export type SubAgentOpenTarget =
  | { sessionId: string; name: string }
  | { sessionId?: null; name: string; evidence: SubAgentPendingEvidence };

function subAgentKeyOf(sessionId: string): string {
  return `${SUBAGENT_TAB_PREFIX}${sessionId}`;
}

function pendingSubAgentKeyOf(cardId: string): string {
  return `${SUBAGENT_TAB_PREFIX}card:${cardId}`;
}

function samePending(a: SubAgentTab["pending"], b: SubAgentTab["pending"]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.cardId === b.cardId && a.teamId === b.teamId
    && a.generation === b.generation && a.resolvable === b.resolvable;
}

function isSubAgentTabKey(key: string): boolean {
  return key.startsWith(SUBAGENT_TAB_PREFIX);
}

/** 已打开文件的编辑缓冲与保存态：归窗口级工作区状态所有者持有，离开任务页/隐藏 pane 不丢。 */
export interface WorkspaceFileEditState {
  view: "preview" | "source";
  sourceText: string | null;
  sourceIdentity: string | null;
  dirty: boolean;
  saving: boolean;
  conflict: boolean;
  sourceError: string | null;
}

export const EMPTY_FILE_EDIT_STATE: WorkspaceFileEditState = {
  view: "preview",
  sourceText: null,
  sourceIdentity: null,
  dirty: false,
  saving: false,
  conflict: false,
  sourceError: null,
};

export interface AttachmentPanelStore {
  /** 顶层 tab 存在性：工作区 home（文件树）、内置浏览器；已开文件见 workspace.openFiles，成员标签见 subAgentTabs。 */
  homeOpen: boolean;
  browserOpen: boolean;
  /** 已打开的子 Agent 成员标签（按点击打开顺序；未点击的成员不出现）。 */
  subAgentTabs: SubAgentTab[];
  workspace: { openFiles: WorkspaceFileTab[] };
  /** 各已打开文件的编辑缓冲/未保存/保存中状态（按文件 key）。 */
  editStates: Record<string, WorkspaceFileEditState>;
  browser: { pages: BrowserPageTab[]; activeKey: string | null };
  /** 顶层激活 tab："home"／"browser"／已开文件 key／成员标签 key；null＝关尽。 */
  activeKey: string | null;
  /** 顶栏开关收起整个停靠区（聊天占全宽）；已开文档与网页保留，展开时恢复。 */
  dockHidden: boolean;
  /** 全屏停靠（占满窗口宽）；再次切换恢复拖宽宽度。 */
  fullscreen: boolean;
  width: number;
  /** 当前会话绑定空间：工作区文件树的数据根（聊天页上报，离开清空）。 */
  spaceId: string | null;
  /** 「+」菜单重开 home tab 并激活。 */
  openHome: () => void;
  /** 会话附件/工作区资源开文件 tab（同附件已开则激活并刷新元数据；workspace＝监控产物/来源）。 */
  openAttachmentTab: (attachment: AttachmentView, source?: "attachment" | "workspace") => void;
  /** 知识库来源文档开文件 tab（同文档已开则激活，展开停靠区）。 */
  openKbDocTab: (target: KbDocTabTarget) => void;
  /** 空间文件经附件桥登记后开文件 tab；失败抛出可展示的错误文案。 */
  openSpaceFileTab: (relPath: string) => Promise<void>;
  /** 开浏览器顶层 tab 并新建网页 tab（可带初始地址）。 */
  openBrowserPage: (url?: string) => void;
  /** 地址变化回写网页 tab（提交地址或 webview 导航）。 */
  setBrowserPageUrl: (key: string, url: string) => void;
  /** 打开/激活子 Agent 成员标签（已开则激活；未解析目标开临时标签）。 */
  openSubAgentTab: (target: SubAgentOpenTarget) => void;
  /** 团队详情/消息代际刷新：按团队 id＋代际证据解析未解析标签并移除已不在团队的成员标签；null＝团队消失清空全部。 */
  reconcileSubAgentTabs: (team: SubAgentTeamIdentity | null, activeGeneration: number | null) => void;
  /** 清空全部子 Agent 成员标签（切 Leader 会话/团队消失/resetDock）。 */
  clearSubAgentTabs: () => void;
  /** 顶层 tab 切换（home/文件/浏览器/成员标签）。 */
  activateTab: (key: string) => void;
  activateBrowserPage: (key: string) => void;
  /** 更新一个已打开文件的编辑缓冲/保存态。 */
  setFileEdit: (key: string, patch: Partial<WorkspaceFileEditState>) => void;
  /** 清除一个文件的编辑缓冲（关闭 tab / 切换任务时）。 */
  clearFileEdit: (key: string) => void;
  /** 关顶层 tab：关最后一个文件回 home；关浏览器清空其网页；关成员标签回邻位；关尽激活 null。 */
  closeTab: (key: string) => void;
  /** 关网页 tab；关最后一个网页保留浏览器顶层 tab（内部空态）。 */
  closeBrowserPage: (key: string) => void;
  /** 路由变化：回默认 home 并清空已开文档、网页与成员标签。 */
  resetDock: () => void;
  setDockHidden: (hidden: boolean) => void;
  /** 任务级开合记忆：聊天页上报当前任务；切换恢复该任务开合（未记忆缺省收起），null＝非任务回默认收起。 */
  setDockSession: (sessionId: string | null) => void;
  setWidth: (width: number) => void;
  setFullscreen: (fullscreen: boolean) => void;
  setSpaceId: (spaceId: string | null) => void;
}

/** 无 provider 时的空壳：组件测试直接渲染聊天子树，停靠区保持默认 home 且无副作用。 */
const detachedStore: AttachmentPanelStore = {
  homeOpen: true,
  browserOpen: false,
  subAgentTabs: [],
  workspace: { openFiles: [] },
  editStates: {},
  browser: { pages: [], activeKey: null },
  activeKey: "home",
  dockHidden: true,
  fullscreen: false,
  width: DEFAULT_PANEL_WIDTH,
  spaceId: null,
  openHome: () => {},
  openAttachmentTab: () => {},
  openKbDocTab: () => {},
  openSpaceFileTab: () => Promise.resolve(),
  openBrowserPage: () => {},
  setBrowserPageUrl: () => {},
  openSubAgentTab: () => {},
  reconcileSubAgentTabs: () => {},
  clearSubAgentTabs: () => {},
  activateTab: () => {},
  activateBrowserPage: () => {},
  setFileEdit: () => {},
  clearFileEdit: () => {},
  closeTab: () => {},
  closeBrowserPage: () => {},
  resetDock: () => {},
  setDockHidden: () => {},
  setDockSession: () => {},
  setWidth: () => {},
  setFullscreen: () => {},
  setSpaceId: () => {},
};

const AttachmentPanelContext = createContext<AttachmentPanelStore>(detachedStore);

/** 附件桥的空间文件登记面（{status,body}；main 为真源收窄）。 */
interface SpaceOpenBridge {
  openSpaceFile?: (spaceId: string, relPath: string) => Promise<{
    status: number;
    body?: { attachment?: AttachmentView; detail?: unknown };
  }>;
}

function spaceBridge(): SpaceOpenBridge | undefined {
  return window.uwork?.attachments as unknown as SpaceOpenBridge | undefined;
}

/** 错误文案：detail 可能是纯文本或 {code,message} 嵌套（main/内核两种错误体）。 */
function errorTextOf(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const detail = (body as Record<string, unknown>).detail;
  if (typeof detail === "string" && detail !== "") return detail;
  if (typeof detail === "object" && detail !== null) {
    const message = (detail as Record<string, unknown>).message;
    if (typeof message === "string" && message !== "") return message;
  }
  return fallback;
}

function pageTitleOf(url: string): string {
  if (url === "") return "新标签页";
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

/** 新增或替换文件 tab：同 key 原位更新元数据，保持既有位置。 */
function upsertFile(files: WorkspaceFileTab[], file: WorkspaceFileTab): WorkspaceFileTab[] {
  const index = files.findIndex((candidate) => candidate.key === file.key);
  if (index < 0) return [...files, file];
  const next = [...files];
  next[index] = file;
  return next;
}

/** 关闭后的激活目标：优先原位置邻位，其次末位。 */
function neighborKey<T extends { key: string }>(items: T[], index: number): string | null {
  const target = items[Math.max(0, Math.min(index, items.length - 1))];
  return target === undefined ? null : target.key;
}

/** 顶层 tab 顺序：home → 文件（开序）→ 浏览器 → 子 Agent 成员标签（开序）。 */
function topKeys(
  homeOpen: boolean,
  files: WorkspaceFileTab[],
  browserOpen: boolean,
  subAgentTabs: SubAgentTab[] = [],
): string[] {
  return [
    ...(homeOpen ? ["home"] : []),
    ...files.map((file) => file.key),
    ...(browserOpen ? ["browser"] : []),
    ...subAgentTabs.map((tab) => tab.key),
  ];
}

export function AttachmentPanelProvider({ children }: { children: ReactNode }) {
  const [homeOpen, setHomeOpen] = useState(true);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [subAgentTabs, setSubAgentTabs] = useState<SubAgentTab[]>([]);
  const [workspace, setWorkspace] = useState<AttachmentPanelStore["workspace"]>({ openFiles: [] });
  const [editStates, setEditStates] = useState<Record<string, WorkspaceFileEditState>>({});
  const [browser, setBrowser] = useState<AttachmentPanelStore["browser"]>({
    pages: [],
    activeKey: null,
  });
  const [activeKey, setActiveKey] = useState<string | null>("home");
  const [dockHidden, setDockHiddenState] = useState(true);
  const [width, setWidthState] = useState(() => (
    typeof window === "undefined" ? DEFAULT_PANEL_WIDTH : defaultPanelWidthOf(window.innerWidth)
  ));
  const widthCustomizedRef = useRef(false);
  const [fullscreen, setFullscreenState] = useState(false);
  const [spaceId, setSpaceIdState] = useState<string | null>(null);
  const nextPageId = useRef(1);
  const dockSessionRef = useRef<string | null>(null);
  const hiddenBySessionRef = useRef<Record<string, boolean>>({});

  // 开合跳变同时写入当前任务记忆；非任务（null）只改显隐不落记忆。
  // 未手动拖宽时，展开即按当前主窗口区宽度重算默认（与聊天面板平分）。
  const applyHidden = useCallback((hidden: boolean) => {
    setDockHiddenState(hidden);
    if (!hidden && !widthCustomizedRef.current && typeof window !== "undefined") {
      setWidthState(defaultPanelWidthOf(window.innerWidth));
    }
    const session = dockSessionRef.current;
    if (session !== null) hiddenBySessionRef.current[session] = hidden;
  }, []);

  const openHome = useCallback(() => {
    setHomeOpen(true);
    setActiveKey("home");
    applyHidden(false);
  }, [applyHidden]);

  const openAttachmentTab = useCallback((
    attachment: AttachmentView,
    source: "attachment" | "workspace" = "attachment",
  ) => {
    const file: WorkspaceFileTab = {
      key: `attachment:${attachment.attachment_id}`,
      source,
      attachmentId: attachment.attachment_id,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
    };
    setWorkspace((previous) => ({ openFiles: upsertFile(previous.openFiles, file) }));
    setActiveKey(file.key);
    applyHidden(false);
  }, [applyHidden]);

  const openKbDocTab = useCallback((target: KbDocTabTarget) => {
    const file: WorkspaceFileTab = {
      key: `kb:${target.kbId}:${target.documentId}`,
      source: "kb",
      kbId: target.kbId,
      documentId: target.documentId,
      name: target.filename,
      mime: "",
      size: 0,
    };
    setWorkspace((previous) => ({ openFiles: upsertFile(previous.openFiles, file) }));
    setActiveKey(file.key);
    applyHidden(false);
  }, [applyHidden]);

  const openSpaceFileTab = useCallback(async (relPath: string) => {
    if (spaceId === null) throw new Error("未选择空间");
    const bridge = spaceBridge();
    if (bridge?.openSpaceFile === undefined) throw new Error("文件通道不可用");
    let result: Awaited<ReturnType<NonNullable<SpaceOpenBridge["openSpaceFile"]>>>;
    try {
      result = await bridge.openSpaceFile(spaceId, relPath);
    } catch {
      throw new Error("打开文件失败");
    }
    const attachment = result.body?.attachment;
    if (result.status !== 200 || attachment === undefined) {
      throw new Error(errorTextOf(result.body, "打开文件失败"));
    }
    const file: WorkspaceFileTab = {
      key: `space:${relPath}`,
      source: "space",
      attachmentId: attachment.attachment_id,
      relPath,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
    };
    setWorkspace((previous) => ({ openFiles: upsertFile(previous.openFiles, file) }));
    setActiveKey(file.key);
    applyHidden(false);
  }, [spaceId, applyHidden]);

  const openBrowserPage = useCallback((url = "") => {
    const key = `page:${nextPageId.current}`;
    nextPageId.current += 1;
    const page: BrowserPageTab = { key, url, title: pageTitleOf(url) };
    setBrowser((previous) => ({ pages: [...previous.pages, page], activeKey: key }));
    setBrowserOpen(true);
    setActiveKey("browser");
    applyHidden(false);
  }, [applyHidden]);

  const setBrowserPageUrl = useCallback((key: string, url: string) => {
    setBrowser((previous) => {
      const page = previous.pages.find((candidate) => candidate.key === key);
      if (page === undefined || page.url === url) return previous;
      return {
        ...previous,
        pages: previous.pages.map((candidate) => (candidate.key === key
          ? { ...candidate, url, title: pageTitleOf(url) }
          : candidate)),
      };
    });
  }, []);

  const activateTab = useCallback((key: string) => {
    setActiveKey(key);
    applyHidden(false);
  }, [applyHidden]);

  const activateBrowserPage = useCallback((key: string) => {
    setBrowser((previous) => ({ ...previous, activeKey: key }));
    setActiveKey("browser");
    applyHidden(false);
  }, [applyHidden]);

  const setFileEdit = useCallback((key: string, patch: Partial<WorkspaceFileEditState>) => {
    setEditStates((previous) => ({
      ...previous,
      [key]: { ...EMPTY_FILE_EDIT_STATE, ...previous[key], ...patch },
    }));
  }, []);

  const clearFileEdit = useCallback((key: string) => {
    setEditStates((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }, []);

  const openSubAgentTab = useCallback((target: SubAgentOpenTarget) => {
    let tab: SubAgentTab;
    if (target.sessionId !== undefined && target.sessionId !== null && target.sessionId !== "") {
      tab = {
        key: subAgentKeyOf(target.sessionId),
        sessionId: target.sessionId,
        name: target.name,
        pending: null,
      };
    } else if ("evidence" in target && target.evidence !== undefined) {
      tab = {
        key: pendingSubAgentKeyOf(target.evidence.cardId),
        sessionId: null,
        name: target.name,
        pending: target.evidence,
      };
    } else {
      return;
    }
    setSubAgentTabs((previous) => (
      previous.some((item) => item.key === tab.key) ? previous : [...previous, tab]
    ));
    setActiveKey(tab.key);
    applyHidden(false);
  }, [applyHidden]);

  const clearSubAgentTabs = useCallback(() => {
    if (subAgentTabs.length === 0) return;
    const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, subAgentTabs);
    const nextKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, []);
    setSubAgentTabs([]);
    if (activeKey !== null && isSubAgentTabKey(activeKey)) {
      setActiveKey(neighborKey(
        nextKeys.map((key) => ({ key })),
        previousKeys.indexOf(activeKey),
      ));
    }
  }, [subAgentTabs, activeKey, homeOpen, workspace, browserOpen]);

  const reconcileSubAgentTabs = useCallback((
    team: SubAgentTeamIdentity | null,
    activeGeneration: number | null,
  ) => {
    if (team === null) {
      clearSubAgentTabs();
      return;
    }
    const bySession = new Map(team.members.map((member) => [member.session_id, member]));
    const createdByName = new Map<string, SubAgentTabMember[]>();
    for (const member of team.members) {
      if (member.role !== "created") continue;
      const list = createdByName.get(member.name) ?? [];
      list.push(member);
      createdByName.set(member.name, list);
    }
    const previous = subAgentTabs;
    const next: SubAgentTab[] = [];
    const keys = new Set<string>();
    const remap = new Map<string, string>();
    const push = (tab: SubAgentTab): void => {
      if (keys.has(tab.key)) return;
      keys.add(tab.key);
      next.push(tab);
    };
    for (const tab of previous) {
      if (tab.sessionId !== null) {
        const member = bySession.get(tab.sessionId);
        if (member === undefined) continue; // 成员已不在团队：标签移除
        push({
          key: tab.key, sessionId: tab.sessionId,
          name: member.name !== "" ? member.name : tab.name, pending: null,
        });
        continue;
      }
      const pending = tab.pending;
      if (pending === null || !pending.resolvable) {
        push(tab);
        continue;
      }
      // 证据链：卡片所属代际必须仍是活跃团队代际；已绑定的团队 id 必须仍一致（团队重建不跨代绑定）
      if (pending.generation === null || activeGeneration === null
          || pending.generation !== activeGeneration) {
        push(tab);
        continue;
      }
      if (pending.teamId !== null && pending.teamId !== team.id) {
        push(tab);
        continue;
      }
      const bound: SubAgentPendingEvidence = pending.teamId === null
        ? { ...pending, teamId: team.id } : pending;
      // 仅按当前团队内 unique created 成员解析（同名邀请成员不参与，不按名称猜）
      const matches = createdByName.get(tab.name) ?? [];
      if (matches.length === 1) {
        const member = matches[0]!;
        const key = subAgentKeyOf(member.session_id);
        remap.set(tab.key, key);
        push({ key, sessionId: member.session_id, name: member.name, pending: null });
      } else {
        push({ ...tab, pending: bound });
      }
    }
    const unchanged = next.length === previous.length
      && next.every((tab, index) => (
        tab.key === previous[index]?.key
        && tab.sessionId === previous[index]?.sessionId
        && tab.name === previous[index]?.name
        && samePending(tab.pending, previous[index]?.pending ?? null)
      ));
    if (unchanged) return;
    setSubAgentTabs(next);
    if (activeKey !== null && isSubAgentTabKey(activeKey)) {
      const mapped = remap.get(activeKey) ?? activeKey;
      if (next.some((tab) => tab.key === mapped)) {
        if (mapped !== activeKey) setActiveKey(mapped);
      } else {
        const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, previous);
        const nextKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, next);
        setActiveKey(neighborKey(
          nextKeys.map((key) => ({ key })),
          previousKeys.indexOf(activeKey),
        ));
      }
    }
  }, [activeKey, browserOpen, clearSubAgentTabs, homeOpen, subAgentTabs, workspace]);

  const closeTab = useCallback((key: string) => {
    if (isSubAgentTabKey(key)) {
      if (!subAgentTabs.some((tab) => tab.key === key)) return;
      const nextTabs = subAgentTabs.filter((tab) => tab.key !== key);
      setSubAgentTabs(nextTabs);
      if (activeKey === key) {
        const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, subAgentTabs);
        const nextKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, nextTabs);
        setActiveKey(neighborKey(
          nextKeys.map((candidate) => ({ key: candidate })),
          previousKeys.indexOf(key),
        ));
      }
      return;
    }
    const nextHome = key === "home" ? false : homeOpen;
    const nextBrowser = key === "browser" ? false : browserOpen;
    const nextFiles = key === "home" || key === "browser"
      ? workspace.openFiles
      : workspace.openFiles.filter((file) => file.key !== key);
    if (key === "home" && !homeOpen) return;
    if (key === "browser" && !browserOpen) return;
    if (key !== "home" && key !== "browser"
      && nextFiles.length === workspace.openFiles.length) return;
    setHomeOpen(nextHome);
    setBrowserOpen(nextBrowser);
    setWorkspace({ openFiles: nextFiles });
    if (key !== "home" && key !== "browser") {
      setEditStates((previous) => {
        if (!(key in previous)) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      });
    }
    if (key === "browser") setBrowser({ pages: [], activeKey: null });
    if (activeKey === key) {
      const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, subAgentTabs);
      const nextKeys = topKeys(nextHome, nextFiles, nextBrowser, subAgentTabs)
        .map((candidate) => ({ key: candidate }));
      setActiveKey(neighborKey(nextKeys, previousKeys.indexOf(key)));
    }
  }, [homeOpen, browserOpen, workspace, activeKey, subAgentTabs]);

  const closeBrowserPage = useCallback((key: string) => {
    const index = browser.pages.findIndex((page) => page.key === key);
    if (index < 0) return;
    const pages = browser.pages.filter((page) => page.key !== key);
    const nextActive = browser.activeKey === key ? neighborKey(pages, index) : browser.activeKey;
    setBrowser({ pages, activeKey: nextActive });
  }, [browser]);

  const resetDock = useCallback(() => {
    setHomeOpen(true);
    setBrowserOpen(false);
    setSubAgentTabs([]);
    setWorkspace({ openFiles: [] });
    setEditStates({});
    setBrowser({ pages: [], activeKey: null });
    setActiveKey("home");
    setFullscreenState(false);
  }, []);

  const setDockHidden = useCallback((hidden: boolean) => {
    applyHidden(hidden);
    if (hidden) setFullscreenState(false);
  }, [applyHidden]);
  const setDockSession = useCallback((next: string | null) => {
    if (dockSessionRef.current === next) return;
    dockSessionRef.current = next;
    setDockHiddenState(next === null ? true : hiddenBySessionRef.current[next] ?? true);
  }, []);
  const setWidth = useCallback((next: number) => {
    widthCustomizedRef.current = true;
    setWidthState(clampPanelWidth(next, window.innerWidth));
  }, []);
  useEffect(() => {
    const onResize = (): void => {
      if (!widthCustomizedRef.current) setWidthState(defaultPanelWidthOf(window.innerWidth));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const setFullscreen = useCallback((next: boolean) => setFullscreenState(next), []);
  const setSpaceId = useCallback((next: string | null) => setSpaceIdState(next), []);

  const value = useMemo(
    () => ({
      homeOpen, browserOpen, subAgentTabs, workspace, editStates, browser, activeKey,
      dockHidden, fullscreen, width, spaceId,
      openHome, openAttachmentTab, openKbDocTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      openSubAgentTab, reconcileSubAgentTabs, clearSubAgentTabs,
      activateTab, activateBrowserPage, setFileEdit, clearFileEdit, closeTab, closeBrowserPage, resetDock,
      setDockHidden, setDockSession, setWidth, setFullscreen, setSpaceId,
    }),
    [
      homeOpen, browserOpen, subAgentTabs, workspace, editStates, browser, activeKey,
      dockHidden, fullscreen, width, spaceId,
      openHome, openAttachmentTab, openKbDocTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      openSubAgentTab, reconcileSubAgentTabs, clearSubAgentTabs,
      activateTab, activateBrowserPage, setFileEdit, clearFileEdit, closeTab, closeBrowserPage, resetDock,
      setDockHidden, setDockSession, setWidth, setFullscreen, setSpaceId,
    ],
  );
  return (
    <AttachmentPanelContext.Provider value={value}>{children}</AttachmentPanelContext.Provider>
  );
}

export function useAttachmentPanel(): AttachmentPanelStore {
  return useContext(AttachmentPanelContext);
}
