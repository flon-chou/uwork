/** 窗口级工作面停靠区状态（设计 §13.7）：与路由内容平级，供聊天页打开、
 *  App 右槽渲染；宽度为窗口级偏好，最小 420px。
 *
 * 三态：未展开（无 tab＝启动卡列表）／展开（tab 内容挤压聊天列）／全屏（内容占满
 *  窗口宽、聊天列隐藏）；收起（dockHidden）保留已开 tab，展开恢复。
 * 多 tab：附件预览按 attachment_id 各自成 tab，工作区文件/内置浏览器各单例；
 *  切 tab 只切可见性，各面板状态（预览目标/树路径/浏览器地址）保留。
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { AttachmentView } from "../api";

export const MIN_PANEL_WIDTH = 420;
const DEFAULT_PANEL_WIDTH = 520;

interface DockTabBase {
  id: string;
  title: string;
}

export interface PreviewDockTab extends DockTabBase {
  kind: "preview";
  attachment: AttachmentView;
}

export interface FilesDockTab extends DockTabBase {
  kind: "files";
}

export interface BrowserDockTab extends DockTabBase {
  kind: "browser";
}

/** 停靠区已开面板：预览按附件、文件与浏览器各单例。 */
export type DockTab = PreviewDockTab | FilesDockTab | BrowserDockTab;

const FILES_TAB: FilesDockTab = { id: "files", kind: "files", title: "工作区文件" };
const BROWSER_TAB: BrowserDockTab = { id: "browser", kind: "browser", title: "内置浏览器" };

export interface AttachmentPanelStore {
  /** 已开面板（顺序即 tab 顺序）；空＝启动卡列表态。 */
  tabs: DockTab[];
  /** 当前激活的 tab；null＝启动卡态。 */
  activeTabId: string | null;
  /** 顶栏开关收起整个停靠区（聊天占全宽）；tab 保留，展开时恢复。 */
  dockHidden: boolean;
  /** 打开附件预览：按 attachment_id 开新 tab 或激活已有 tab。 */
  openAttachment: (attachment: AttachmentView) => void;
  /** 打开工作区文件面板（单例 tab）。 */
  openFiles: () => void;
  /** 打开内置浏览器面板（单例 tab）。 */
  openBrowser: () => void;
  activateTab: (id: string) => void;
  /** 关闭 tab；关最后一个回到启动卡。 */
  closeTab: (id: string) => void;
  /** 回到启动卡（清空全部 tab；路由变化时调用）。 */
  backToLauncher: () => void;
  setDockHidden: (hidden: boolean) => void;
  width: number;
  setWidth: (width: number) => void;
  /** 全屏停靠（占满窗口宽）；再次切换恢复拖宽宽度。 */
  fullscreen: boolean;
  setFullscreen: (fullscreen: boolean) => void;
  /** 当前会话绑定空间：工作区文件面板的数据根（聊天页上报，离开清空）。 */
  spaceId: string | null;
  setSpaceId: (spaceId: string | null) => void;
}

/** 无 provider 时的空壳：组件测试直接渲染聊天子树，停靠区保持启动卡且无副作用。 */
const detachedStore: AttachmentPanelStore = {
  tabs: [],
  activeTabId: null,
  dockHidden: false,
  openAttachment: () => {},
  openFiles: () => {},
  openBrowser: () => {},
  activateTab: () => {},
  closeTab: () => {},
  backToLauncher: () => {},
  setDockHidden: () => {},
  width: DEFAULT_PANEL_WIDTH,
  setWidth: () => {},
  fullscreen: false,
  setFullscreen: () => {},
  spaceId: null,
  setSpaceId: () => {},
};

const AttachmentPanelContext = createContext<AttachmentPanelStore>(detachedStore);

/** 新增或激活 tab：已有则原位更新标题（预览目标可能换了元数据），无则追加。 */
function upsertTab(tabs: DockTab[], tab: DockTab): DockTab[] {
  const index = tabs.findIndex((candidate) => candidate.id === tab.id);
  if (index < 0) return [...tabs, tab];
  const next = [...tabs];
  next[index] = tab;
  return next;
}

export function AttachmentPanelProvider({ children }: { children: ReactNode }) {
  const [tabs, setTabs] = useState<DockTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [dockHidden, setDockHiddenState] = useState(false);
  const [width, setWidthState] = useState(DEFAULT_PANEL_WIDTH);
  const [fullscreen, setFullscreenState] = useState(false);
  const [spaceId, setSpaceIdState] = useState<string | null>(null);

  const openAttachment = useCallback((attachment: AttachmentView) => {
    const tab: PreviewDockTab = {
      id: `preview:${attachment.attachment_id}`,
      kind: "preview",
      title: attachment.name,
      attachment,
    };
    setTabs((previous) => upsertTab(previous, tab));
    setActiveTabId(tab.id);
    setDockHiddenState(false);
  }, []);
  const openFiles = useCallback(() => {
    setTabs((previous) => upsertTab(previous, FILES_TAB));
    setActiveTabId(FILES_TAB.id);
    setDockHiddenState(false);
  }, []);
  const openBrowser = useCallback(() => {
    setTabs((previous) => upsertTab(previous, BROWSER_TAB));
    setActiveTabId(BROWSER_TAB.id);
    setDockHiddenState(false);
  }, []);
  const activateTab = useCallback((id: string) => {
    setActiveTabId(id);
    setDockHiddenState(false);
  }, []);
  const closeTab = useCallback((id: string) => {
    const index = tabs.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    const next = tabs.filter((tab) => tab.id !== id);
    setTabs(next);
    if (activeTabId === id) {
      const neighbor = next[Math.min(index, next.length - 1)];
      setActiveTabId(neighbor === undefined ? null : neighbor.id);
    }
  }, [tabs, activeTabId]);
  const backToLauncher = useCallback(() => {
    setTabs([]);
    setActiveTabId(null);
    setFullscreenState(false);
  }, []);
  const setDockHidden = useCallback((hidden: boolean) => {
    setDockHiddenState(hidden);
    if (hidden) setFullscreenState(false);
  }, []);
  const setWidth = useCallback((next: number) => {
    setWidthState(Math.max(MIN_PANEL_WIDTH, next));
  }, []);
  const setFullscreen = useCallback((next: boolean) => setFullscreenState(next), []);
  const setSpaceId = useCallback((next: string | null) => setSpaceIdState(next), []);

  const value = useMemo(
    () => ({
      tabs, activeTabId, dockHidden, openAttachment, openFiles, openBrowser,
      activateTab, closeTab, backToLauncher, setDockHidden, width, setWidth,
      fullscreen, setFullscreen, spaceId, setSpaceId,
    }),
    [
      tabs, activeTabId, dockHidden, openAttachment, openFiles, openBrowser,
      activateTab, closeTab, backToLauncher, setDockHidden, width, setWidth,
      fullscreen, setFullscreen, spaceId, setSpaceId,
    ],
  );
  return (
    <AttachmentPanelContext.Provider value={value}>{children}</AttachmentPanelContext.Provider>
  );
}

export function useAttachmentPanel(): AttachmentPanelStore {
  return useContext(AttachmentPanelContext);
}