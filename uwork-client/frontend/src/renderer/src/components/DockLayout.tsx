/** 内容区停靠布局（设计 §13.7；2026-12-05 裁定：与聊天主卡同处侧栏右内容区窗口）。
 *  AppShell 内挂载：主卡（聊天/页面）与停靠区平级，占内容区右侧并挤压主卡宽度；
 *  全屏遮罩只盖内容区，侧栏完整保留。内容为顶层 tab 面板（home/文件/浏览器），
 *  面板自带 tab 栏与全屏/收起图标；收起时不渲染。
 */

import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { parseChatPath } from "../pages/chat/ChatWorkspace";
import { WorkspacePanel } from "./WorkspacePanel";
import { useAttachmentPanel } from "./attachmentPanelStore";

function DockSurface(): React.ReactNode {
  const { dockHidden, fullscreen, width, setWidth } = useAttachmentPanel();
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const beginDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    dragRef.current = { startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null) return;
    setWidth(drag.startWidth + drag.startX - event.clientX);
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current === null) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };
  if (dockHidden) return null;
  // style-dynamic：全屏由样式类占满（保留同档边距），展开态宽度由拖拽驱动
  const surfaceStyle = fullscreen ? undefined : { width };
  return (
    <aside
      className={`uw-dock-surface${fullscreen ? " is-fullscreen" : ""}`}
      style={surfaceStyle}
      aria-label="工作面"
    >
      {!fullscreen && (
        <div
          className="uw-dock-drag"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整停靠区宽度"
          onPointerDown={beginDrag}
          onPointerMove={moveDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      )}
      <WorkspacePanel />
    </aside>
  );
}

/** 停靠布局框：路由变化重置 tab 回默认 home；仅任务路由（/chat/:sessionId）渲染停靠区，
 *  新建任务页与非任务页不渲染。data-dock 供融合样式切换：展开时主卡与停靠区贴边、1px 分割线分界。 */
export function AppDock({ children }: { children: React.ReactNode }) {
  const { fullscreen, dockHidden, resetDock } = useAttachmentPanel();
  const { pathname } = useLocation();
  const inTask = parseChatPath(pathname) !== null;
  const lastTaskPath = useRef<string | null>(null);
  // 仅任务之间切换时重置（切会话/任务）；进入设置等非任务页保留已开文件与编辑缓冲，
  // 返回原任务不丢（S4 编辑所有权收敛）。
  useEffect(() => {
    if (!inTask) return;
    if (lastTaskPath.current !== null && lastTaskPath.current !== pathname) resetDock();
    lastTaskPath.current = pathname;
  }, [pathname, inTask, resetDock]);
  return (
    <div className={`uw-app-dock${fullscreen ? " is-fullscreen" : ""}`}
      data-dock={inTask && !dockHidden ? "open" : "closed"}>
      <div className="uw-app-dock-main">{children}</div>
      {inTask && <DockSurface />}
    </div>
  );
}