/** 工作面停靠区启动卡与窗口图标（设计 §13.7）：启动卡两卡切换停靠内容
 *  （工作区文档面板／内置浏览器），与 Qoder 工具列表同形；窗口图标供各面板
 *  头行1 右侧复用（全屏/收起）。
 */

import type { SVGProps } from "react";
import { Button, Tooltip } from "antd";
import {
  FolderOpenOutlined, FullscreenExitOutlined, FullscreenOutlined, GlobalOutlined,
} from "@ant-design/icons";
import { useAttachmentPanel } from "./attachmentPanelStore";

type DockIconProps = SVGProps<SVGSVGElement> & { size?: number };

/** 右侧面板布局细线图标：聊天顶栏开关与面板收起共用（描线款，随明暗轴）。 */
export function IconDockPanel({ size = 15, ...props }: DockIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
      aria-hidden="true"
      {...props}
    >
      <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M15.25 4.75v14.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** 面板头行1 右侧：全屏切换与收起停靠区。 */
export function DockWindowActions({ onCollapse }: { onCollapse: () => void }) {
  const { fullscreen, setFullscreen } = useAttachmentPanel();
  return (
    <>
      <Tooltip title={fullscreen ? "退出全屏" : "全屏"}>
        <Button
          type="text"
          size="small"
          aria-label={fullscreen ? "退出全屏" : "全屏"}
          onClick={() => setFullscreen(!fullscreen)}
        >
          {fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
        </Button>
      </Tooltip>
      <Tooltip title="收起工作面">
        <Button type="text" size="small" aria-label="收起工作面" onClick={onCollapse}>
          <IconDockPanel />
        </Button>
      </Tooltip>
    </>
  );
}

export function DockLauncher() {
  const { setDockContent, openBrowserPage } = useAttachmentPanel();
  return (
    <div className="uw-dock-launcher">
      <button
        type="button"
        className="uw-dock-launcher-card"
        aria-label="打开工作区文件"
        onClick={() => setDockContent("workspace")}
      >
        <span className="uw-dock-launcher-icon"><FolderOpenOutlined /></span>
        <span className="uw-dock-launcher-title">打开工作区文件</span>
      </button>
      <button
        type="button"
        className="uw-dock-launcher-card"
        aria-label="打开内置浏览器"
        onClick={() => openBrowserPage()}
      >
        <span className="uw-dock-launcher-icon"><GlobalOutlined /></span>
        <span className="uw-dock-launcher-title">打开内置浏览器</span>
      </button>
    </div>
  );
}