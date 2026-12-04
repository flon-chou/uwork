/** 工作面停靠区启动卡与 tab 栏（设计 §13.7）：无 tab 时展示启动卡列表；
 *  头行1 为已开面板 tab 栏＋全屏/收起图标组，与普通内容面板同位。
 */

import type { SVGProps } from "react";
import { Button, Dropdown, Tooltip } from "antd";
import {
  CloseOutlined, FolderOpenOutlined, FullscreenExitOutlined, FullscreenOutlined,
  GlobalOutlined, PlusOutlined,
} from "@ant-design/icons";
import { useAttachmentPanel } from "./attachmentPanelStore";

type DockIconProps = SVGProps<SVGSVGElement> & { size?: number };

/** 右侧面板布局细线图标：聊天顶栏开关与 tab 栏收起共用（描线款，随明暗轴）。 */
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

/** 头行1：tab 栏（标题＋关闭×）与右图标组（打开面板/全屏/收起停靠区）。 */
export function DockTabBar() {
  const {
    tabs, activeTabId, activateTab, closeTab, openFiles, openBrowser,
    fullscreen, setFullscreen, setDockHidden,
  } = useAttachmentPanel();
  const openMenu = {
    items: [
      { key: "files", label: "打开工作区文件" },
      { key: "browser", label: "打开内置浏览器" },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "files") openFiles();
      if (key === "browser") openBrowser();
    },
  };
  return (
    <div className="uw-dock-tabs">
      <div className="uw-dock-tab-list" role="tablist" aria-label="工作面面板">
        {tabs.map((tab) => (
          <div key={tab.id} className={`uw-dock-tab${tab.id === activeTabId ? " is-active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === activeTabId}
              className="uw-dock-tab-label"
              title={tab.title}
              onClick={() => activateTab(tab.id)}
            >
              {tab.title}
            </button>
            <button
              type="button"
              className="uw-dock-tab-close"
              aria-label={`关闭${tab.title}`}
              onClick={() => closeTab(tab.id)}
            >
              <CloseOutlined />
            </button>
          </div>
        ))}
      </div>
      <div className="uw-dock-tab-actions">
        <Dropdown trigger={["click"]} placement="bottomRight" menu={openMenu}>
          <Button type="text" size="small" aria-label="打开面板" title="打开面板">
            <PlusOutlined />
          </Button>
        </Dropdown>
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
          <Button type="text" size="small" aria-label="收起工作面" onClick={() => setDockHidden(true)}>
            <IconDockPanel />
          </Button>
        </Tooltip>
      </div>
    </div>
  );
}

export function DockLauncher() {
  const { openFiles, openBrowser } = useAttachmentPanel();
  return (
    <div className="uw-dock-launcher">
      <button
        type="button"
        className="uw-dock-launcher-card"
        aria-label="打开工作区文件"
        onClick={openFiles}
      >
        <span className="uw-dock-launcher-icon"><FolderOpenOutlined /></span>
        <span className="uw-dock-launcher-title">打开工作区文件</span>
      </button>
      <button
        type="button"
        className="uw-dock-launcher-card"
        aria-label="打开内置浏览器"
        onClick={openBrowser}
      >
        <span className="uw-dock-launcher-icon"><GlobalOutlined /></span>
        <span className="uw-dock-launcher-title">打开内置浏览器</span>
      </button>
    </div>
  );
}