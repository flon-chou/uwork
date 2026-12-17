/** 窗口级工作面停靠区状态（设计 §13.7；2026-12-05 Qoder 同款裁定）：与路由内容平级，
 *  供聊天页打开、App 右槽渲染；宽度为窗口级偏好，最小 420px。
 *
 * 顶层 tab 模型（无启动卡）：工作区 home（「工作区文件」＋文件树）／已开文件 tab／
 *  内置浏览器顶层 tab（内部再组织网页 tab）；各 tab 悬停显关闭钮。缺省 home 激活、
 *  收起（启动不占右侧空间），经聊天顶栏开关或打开附件展开；关最后一个文件 tab 回
 *  home，关尽顶层 tab 为空（「+」可重开）；路由变化 resetDock 回默认 home。
 * 开合按任务记录记忆（setDockSession 上报当前任务，切换恢复各自开合、未记忆缺省收起），
 *  停靠区仅任务路由挂载（App 层门控，新建任务页与非任务页不渲染）；
 *  全屏（内容占满窗口宽、聊天列隐藏）与收起（dockHidden，保留已开文件与网页）。
 */

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { AttachmentView } from "../api";

export const MIN_PANEL_WIDTH = 420;
const DEFAULT_PANEL_WIDTH = 520;
/** 拖宽上限口径（与 chat.css `.uw-dock-surface` max-width 同源）：窗口宽扣除侧栏 232、
 *  聊天卡最小宽 520 与卡缘 16，余量给停靠区且不低于 MIN_PANEL_WIDTH。 */
const SIDEBAR_WIDTH = 232;
const CHAT_MIN_WIDTH = 520;
const DOCK_GUTTER = 16;

/** 工作区面板内的一份已打开文档（附件来源或空间文件来源）。 */
export interface WorkspaceFileTab {
  key: string;
  source: "attachment" | "space";
  attachmentId?: string;
  relPath?: string;
  name: string;
  mime: string;
  size: number;
}

/** 内置浏览器的网页 tab。 */
export interface BrowserPageTab {
  key: string;
  url: string;
  title: string;
}

export interface AttachmentPanelStore {
  /** 顶层 tab 存在性：工作区 home（文件树）、内置浏览器与子 Agent；已开文件见 workspace.openFiles。 */
  homeOpen: boolean;
  browserOpen: boolean;
  /** 子 Agent 顶层 tab（随当前会话团队详情出现；无团队不渲染，不由「+」菜单新建）。 */
  subAgentOpen: boolean;
  /** 子 Agent tab 当前选中的成员 session_id。 */
  subAgentSelected: string | null;
  workspace: { openFiles: WorkspaceFileTab[] };
  browser: { pages: BrowserPageTab[]; activeKey: string | null };
  /** 顶层激活 tab："home"／"browser"／已开文件 key／"subagents"；null＝关尽。 */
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
  /** 会话附件开文件 tab（同附件已开则激活并刷新元数据）。 */
  openAttachmentTab: (attachment: AttachmentView) => void;
  /** 空间文件经附件桥登记后开文件 tab；失败抛出可展示的错误文案。 */
  openSpaceFileTab: (relPath: string) => Promise<void>;
  /** 开浏览器顶层 tab 并新建网页 tab（可带初始地址）。 */
  openBrowserPage: (url?: string) => void;
  /** 地址变化回写网页 tab（提交地址或 webview 导航）。 */
  setBrowserPageUrl: (key: string, url: string) => void;
  /** 子 Agent tab 存在性（团队出现/消失时由聊天页同步；关闭时若激活则回邻位）。 */
  setSubAgentOpen: (open: boolean) => void;
  /** 打开子 Agent tab 并展开工作面（可同时选中成员；null 清空选中、未传保持）。 */
  openSubAgentTab: (memberSessionId?: string | null) => void;
  /** 子 Agent tab 内选中成员。 */
  selectSubAgent: (sessionId: string | null) => void;
  /** 顶层 tab 切换（home/文件/浏览器/子 Agent）。 */
  activateTab: (key: string) => void;
  activateBrowserPage: (key: string) => void;
  /** 关顶层 tab：关最后一个文件回 home；关浏览器清空其网页；关子 Agent 回邻位；关尽激活 null。 */
  closeTab: (key: string) => void;
  /** 关网页 tab；关最后一个网页保留浏览器顶层 tab（内部空态）。 */
  closeBrowserPage: (key: string) => void;
  /** 路由变化：回默认 home 并清空已开文档与网页。 */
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
  subAgentOpen: false,
  subAgentSelected: null,
  workspace: { openFiles: [] },
  browser: { pages: [], activeKey: null },
  activeKey: "home",
  dockHidden: true,
  fullscreen: false,
  width: DEFAULT_PANEL_WIDTH,
  spaceId: null,
  openHome: () => {},
  openAttachmentTab: () => {},
  openSpaceFileTab: () => Promise.resolve(),
  openBrowserPage: () => {},
  setBrowserPageUrl: () => {},
  setSubAgentOpen: () => {},
  openSubAgentTab: () => {},
  selectSubAgent: () => {},
  activateTab: () => {},
  activateBrowserPage: () => {},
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

/** 顶层 tab 顺序：home → 文件（开序）→ 浏览器 → 子 Agent。 */
function topKeys(
  homeOpen: boolean,
  files: WorkspaceFileTab[],
  browserOpen: boolean,
  subAgentOpen = false,
): string[] {
  return [
    ...(homeOpen ? ["home"] : []),
    ...files.map((file) => file.key),
    ...(browserOpen ? ["browser"] : []),
    ...(subAgentOpen ? ["subagents"] : []),
  ];
}

export function AttachmentPanelProvider({ children }: { children: ReactNode }) {
  const [homeOpen, setHomeOpen] = useState(true);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [subAgentOpen, setSubAgentOpenState] = useState(false);
  const [subAgentSelected, setSubAgentSelectedState] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<AttachmentPanelStore["workspace"]>({ openFiles: [] });
  const [browser, setBrowser] = useState<AttachmentPanelStore["browser"]>({
    pages: [],
    activeKey: null,
  });
  const [activeKey, setActiveKey] = useState<string | null>("home");
  const [dockHidden, setDockHiddenState] = useState(true);
  const [width, setWidthState] = useState(DEFAULT_PANEL_WIDTH);
  const [fullscreen, setFullscreenState] = useState(false);
  const [spaceId, setSpaceIdState] = useState<string | null>(null);
  const nextPageId = useRef(1);
  const dockSessionRef = useRef<string | null>(null);
  const hiddenBySessionRef = useRef<Record<string, boolean>>({});

  // 开合跳变同时写入当前任务记忆；非任务（null）只改显隐不落记忆
  const applyHidden = useCallback((hidden: boolean) => {
    setDockHiddenState(hidden);
    const session = dockSessionRef.current;
    if (session !== null) hiddenBySessionRef.current[session] = hidden;
  }, []);

  const openHome = useCallback(() => {
    setHomeOpen(true);
    setActiveKey("home");
    applyHidden(false);
  }, [applyHidden]);

  const openAttachmentTab = useCallback((attachment: AttachmentView) => {
    const file: WorkspaceFileTab = {
      key: `attachment:${attachment.attachment_id}`,
      source: "attachment",
      attachmentId: attachment.attachment_id,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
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

  const setSubAgentOpen = useCallback((open: boolean) => {
    if (open) {
      setSubAgentOpenState(true);
      return;
    }
    if (!subAgentOpen) return;
    setSubAgentOpenState(false);
    if (activeKey === "subagents") {
      const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, true);
      const nextKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, false)
        .map((key) => ({ key }));
      setActiveKey(neighborKey(nextKeys, previousKeys.indexOf("subagents")));
    }
  }, [subAgentOpen, activeKey, homeOpen, browserOpen, workspace]);

  const openSubAgentTab = useCallback((memberSessionId?: string | null) => {
    if (memberSessionId !== undefined) setSubAgentSelectedState(memberSessionId);
    setSubAgentOpenState(true);
    setActiveKey("subagents");
    applyHidden(false);
  }, [applyHidden]);

  const selectSubAgent = useCallback((sessionId: string | null) => {
    setSubAgentSelectedState(sessionId);
  }, []);

  const closeTab = useCallback((key: string) => {
    const nextHome = key === "home" ? false : homeOpen;
    const nextBrowser = key === "browser" ? false : browserOpen;
    const nextSubAgent = key === "subagents" ? false : subAgentOpen;
    const nextFiles = key === "home" || key === "browser" || key === "subagents"
      ? workspace.openFiles
      : workspace.openFiles.filter((file) => file.key !== key);
    if (key === "home" && !homeOpen) return;
    if (key === "browser" && !browserOpen) return;
    if (key === "subagents" && !subAgentOpen) return;
    if (key !== "home" && key !== "browser" && key !== "subagents"
      && nextFiles.length === workspace.openFiles.length) return;
    setHomeOpen(nextHome);
    setBrowserOpen(nextBrowser);
    setSubAgentOpenState(nextSubAgent);
    if (key === "subagents") setSubAgentSelectedState(null);
    setWorkspace({ openFiles: nextFiles });
    if (key === "browser") setBrowser({ pages: [], activeKey: null });
    if (activeKey === key) {
      const previousKeys = topKeys(homeOpen, workspace.openFiles, browserOpen, subAgentOpen);
      const nextKeys = topKeys(nextHome, nextFiles, nextBrowser, nextSubAgent)
        .map((k) => ({ key: k }));
      setActiveKey(neighborKey(nextKeys, previousKeys.indexOf(key)));
    }
  }, [homeOpen, browserOpen, subAgentOpen, workspace, activeKey]);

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
    setSubAgentOpenState(false);
    setSubAgentSelectedState(null);
    setWorkspace({ openFiles: [] });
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
    const ceiling = Math.max(MIN_PANEL_WIDTH,
      window.innerWidth - SIDEBAR_WIDTH - CHAT_MIN_WIDTH - DOCK_GUTTER);
    setWidthState(Math.min(Math.max(MIN_PANEL_WIDTH, next), ceiling));
  }, []);
  const setFullscreen = useCallback((next: boolean) => setFullscreenState(next), []);
  const setSpaceId = useCallback((next: string | null) => setSpaceIdState(next), []);

  const value = useMemo(
    () => ({
      homeOpen, browserOpen, subAgentOpen, subAgentSelected, workspace, browser, activeKey,
      dockHidden, fullscreen, width, spaceId,
      openHome, openAttachmentTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      setSubAgentOpen, openSubAgentTab, selectSubAgent,
      activateTab, activateBrowserPage, closeTab, closeBrowserPage, resetDock,
      setDockHidden, setDockSession, setWidth, setFullscreen, setSpaceId,
    }),
    [
      homeOpen, browserOpen, subAgentOpen, subAgentSelected, workspace, browser, activeKey,
      dockHidden, fullscreen, width, spaceId,
      openHome, openAttachmentTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      setSubAgentOpen, openSubAgentTab, selectSubAgent,
      activateTab, activateBrowserPage, closeTab, closeBrowserPage, resetDock,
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