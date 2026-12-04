/** 附件预览面板的窗口级停靠状态（设计 §13.7）：与路由内容平级，供聊天页打开、
 *  App 右槽渲染；宽度为窗口级偏好，最小 420px。
 */

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { AttachmentView } from "../api";

export const MIN_PANEL_WIDTH = 420;
const DEFAULT_PANEL_WIDTH = 520;

export interface AttachmentPanelStore {
  /** 当前预览目标；null＝面板收起。 */
  attachment: AttachmentView | null;
  openAttachment: (attachment: AttachmentView) => void;
  close: () => void;
  width: number;
  setWidth: (width: number) => void;
  /** 全屏停靠（占满窗口宽）；再次切换恢复拖宽宽度。 */
  fullscreen: boolean;
  setFullscreen: (fullscreen: boolean) => void;
}

/** 无 provider 时的空壳：组件测试直接渲染聊天子树，面板保持收起且无副作用。 */
const detachedStore: AttachmentPanelStore = {
  attachment: null,
  openAttachment: () => {},
  close: () => {},
  width: DEFAULT_PANEL_WIDTH,
  setWidth: () => {},
  fullscreen: false,
  setFullscreen: () => {},
};

const AttachmentPanelContext = createContext<AttachmentPanelStore>(detachedStore);

export function AttachmentPanelProvider({ children }: { children: ReactNode }) {
  const [attachment, setAttachment] = useState<AttachmentView | null>(null);
  const [width, setWidthState] = useState(DEFAULT_PANEL_WIDTH);
  const [fullscreen, setFullscreen] = useState(false);
  const openAttachment = useCallback((next: AttachmentView) => setAttachment(next), []);
  const close = useCallback(() => {
    setAttachment(null);
    setFullscreen(false);
  }, []);
  const setWidth = useCallback((next: number) => {
    setWidthState(Math.max(MIN_PANEL_WIDTH, next));
  }, []);
  const value = useMemo(
    () => ({ attachment, openAttachment, close, width, setWidth, fullscreen, setFullscreen }),
    [attachment, openAttachment, close, width, setWidth, fullscreen],
  );
  return (
    <AttachmentPanelContext.Provider value={value}>{children}</AttachmentPanelContext.Provider>
  );
}

export function useAttachmentPanel(): AttachmentPanelStore {
  return useContext(AttachmentPanelContext);
}