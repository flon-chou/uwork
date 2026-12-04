/** 窗口级工作面停靠区状态（设计 §13.7）：与路由内容平级，供聊天页打开、
 *  App 右槽渲染；宽度为窗口级偏好，最小 420px。
 *
 * 内容三态：启动卡（launcher）／单工作区面板（workspace）／内置浏览器（browser）；
 *  缺省收起（2026-12-05 走查裁定：启动不占右侧空间），经聊天顶栏开关或打开附件展开；
 *  全屏（内容占满窗口宽、聊天列隐藏）与收起（dockHidden，保留已开文件与网页）。
 * 工作区面板内以文件文档 tab 组织：本会话附件与绑定空间文件同面板打开，各 tab
 *  独立保留预览/编辑状态；浏览器以网页 tab 组织，切页保留各自地址。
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

export type DockContent = "launcher" | "workspace" | "browser";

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
  /** 停靠区内容：启动卡／工作区／浏览器。 */
  dockContent: DockContent;
  workspace: { openFiles: WorkspaceFileTab[]; activeKey: string | null };
  browser: { pages: BrowserPageTab[]; activeKey: string | null };
  /** 顶栏开关收起整个停靠区（聊天占全宽）；已开文档与网页保留，展开时恢复。 */
  dockHidden: boolean;
  /** 全屏停靠（占满窗口宽）；再次切换恢复拖宽宽度。 */
  fullscreen: boolean;
  width: number;
  /** 当前会话绑定空间：工作区文件树的数据根（聊天页上报，离开清空）。 */
  spaceId: string | null;
  setDockContent: (content: DockContent) => void;
  /** 会话附件开文件 tab（同附件已开则激活并刷新元数据）。 */
  openAttachmentTab: (attachment: AttachmentView) => void;
  /** 空间文件经附件桥登记后开文件 tab；失败抛出可展示的错误文案。 */
  openSpaceFileTab: (relPath: string) => Promise<void>;
  /** 新建网页 tab（可带初始地址）；并切到浏览器。 */
  openBrowserPage: (url?: string) => void;
  /** 地址变化回写网页 tab（提交地址或 webview 导航）。 */
  setBrowserPageUrl: (key: string, url: string) => void;
  activateWorkspaceFile: (key: string) => void;
  activateBrowserPage: (key: string) => void;
  /** 关闭文件或网页 tab；关掉最后一个网页回启动卡。 */
  closeTab: (kind: "workspace" | "browser", key: string) => void;
  /** 回到启动卡并清空已开文档与网页（路由变化时调用）。 */
  backToLauncher: () => void;
  setDockHidden: (hidden: boolean) => void;
  setWidth: (width: number) => void;
  setFullscreen: (fullscreen: boolean) => void;
  setSpaceId: (spaceId: string | null) => void;
}

/** 无 provider 时的空壳：组件测试直接渲染聊天子树，停靠区保持启动卡且无副作用。 */
const detachedStore: AttachmentPanelStore = {
  dockContent: "launcher",
  workspace: { openFiles: [], activeKey: null },
  browser: { pages: [], activeKey: null },
  dockHidden: true,
  fullscreen: false,
  width: DEFAULT_PANEL_WIDTH,
  spaceId: null,
  setDockContent: () => {},
  openAttachmentTab: () => {},
  openSpaceFileTab: () => Promise.resolve(),
  openBrowserPage: () => {},
  setBrowserPageUrl: () => {},
  activateWorkspaceFile: () => {},
  activateBrowserPage: () => {},
  closeTab: () => {},
  backToLauncher: () => {},
  setDockHidden: () => {},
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

export function AttachmentPanelProvider({ children }: { children: ReactNode }) {
  const [dockContent, setDockContentState] = useState<DockContent>("launcher");
  const [workspace, setWorkspace] = useState<AttachmentPanelStore["workspace"]>({
    openFiles: [],
    activeKey: null,
  });
  const [browser, setBrowser] = useState<AttachmentPanelStore["browser"]>({
    pages: [],
    activeKey: null,
  });
  const [dockHidden, setDockHiddenState] = useState(true);
  const [width, setWidthState] = useState(DEFAULT_PANEL_WIDTH);
  const [fullscreen, setFullscreenState] = useState(false);
  const [spaceId, setSpaceIdState] = useState<string | null>(null);
  const nextPageId = useRef(1);

  const setDockContent = useCallback((content: DockContent) => {
    setDockContentState(content);
    if (content !== "launcher") setDockHiddenState(false);
  }, []);

  const openAttachmentTab = useCallback((attachment: AttachmentView) => {
    const file: WorkspaceFileTab = {
      key: `attachment:${attachment.attachment_id}`,
      source: "attachment",
      attachmentId: attachment.attachment_id,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
    };
    setWorkspace((previous) => ({
      openFiles: upsertFile(previous.openFiles, file),
      activeKey: file.key,
    }));
    setDockContentState("workspace");
    setDockHiddenState(false);
  }, []);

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
    setWorkspace((previous) => ({
      openFiles: upsertFile(previous.openFiles, file),
      activeKey: file.key,
    }));
    setDockContentState("workspace");
    setDockHiddenState(false);
  }, [spaceId]);

  const openBrowserPage = useCallback((url = "") => {
    const key = `page:${nextPageId.current}`;
    nextPageId.current += 1;
    const page: BrowserPageTab = { key, url, title: pageTitleOf(url) };
    setBrowser((previous) => ({ pages: [...previous.pages, page], activeKey: key }));
    setDockContentState("browser");
    setDockHiddenState(false);
  }, []);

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

  const activateWorkspaceFile = useCallback((key: string) => {
    setWorkspace((previous) => ({ ...previous, activeKey: key }));
    setDockContentState("workspace");
    setDockHiddenState(false);
  }, []);

  const activateBrowserPage = useCallback((key: string) => {
    setBrowser((previous) => ({ ...previous, activeKey: key }));
    setDockContentState("browser");
    setDockHiddenState(false);
  }, []);

  const closeTab = useCallback((kind: "workspace" | "browser", key: string) => {
    if (kind === "workspace") {
      const index = workspace.openFiles.findIndex((file) => file.key === key);
      if (index < 0) return;
      const openFiles = workspace.openFiles.filter((file) => file.key !== key);
      const activeKey = workspace.activeKey === key
        ? neighborKey(openFiles, index)
        : workspace.activeKey;
      setWorkspace({ openFiles, activeKey });
      return;
    }
    const index = browser.pages.findIndex((page) => page.key === key);
    if (index < 0) return;
    const pages = browser.pages.filter((page) => page.key !== key);
    const activeKey = browser.activeKey === key ? neighborKey(pages, index) : browser.activeKey;
    setBrowser({ pages, activeKey });
    if (pages.length === 0) setDockContentState("launcher");
  }, [workspace, browser]);

  const backToLauncher = useCallback(() => {
    setDockContentState("launcher");
    setWorkspace({ openFiles: [], activeKey: null });
    setBrowser({ pages: [], activeKey: null });
    setFullscreenState(false);
  }, []);

  const setDockHidden = useCallback((hidden: boolean) => {
    setDockHiddenState(hidden);
    if (hidden) setFullscreenState(false);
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
      dockContent, workspace, browser, dockHidden, fullscreen, width, spaceId,
      setDockContent, openAttachmentTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      activateWorkspaceFile, activateBrowserPage, closeTab, backToLauncher,
      setDockHidden, setWidth, setFullscreen, setSpaceId,
    }),
    [
      dockContent, workspace, browser, dockHidden, fullscreen, width, spaceId,
      setDockContent, openAttachmentTab, openSpaceFileTab, openBrowserPage, setBrowserPageUrl,
      activateWorkspaceFile, activateBrowserPage, closeTab, backToLauncher,
      setDockHidden, setWidth, setFullscreen, setSpaceId,
    ],
  );
  return (
    <AttachmentPanelContext.Provider value={value}>{children}</AttachmentPanelContext.Provider>
  );
}

export function useAttachmentPanel(): AttachmentPanelStore {
  return useContext(AttachmentPanelContext);
}