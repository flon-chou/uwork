/** 工作面停靠区窗口图标（设计 §13.7）：面板头行 tab 栏右侧复用（全屏/收起）。
 *  启动卡已于 2026-12-05 删除（Qoder 同款顶层 tab 模型），新开入口在 tab 栏「+」菜单。
 */

import type { SVGProps } from "react";
import { Button, Tooltip } from "antd";
import { FullscreenExitOutlined, FullscreenOutlined } from "@ant-design/icons";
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

/** 面板头行 tab 栏右侧：全屏切换与收起停靠区。展开态收起钮恒选中（面染），
 *  与聊天顶栏收起态的非选中展开钮成对（2026-12-05 裁定）。 */
export function DockWindowActions({ onCollapse }: { onCollapse: () => void }) {
  const { fullscreen, setFullscreen } = useAttachmentPanel();
  return (
    <>
      <Tooltip title={fullscreen ? "退出全屏" : "全屏"}>
        <Button
          type="text"
          size="small"
          aria-label={fullscreen ? "退出全屏" : "全屏"}
          className={fullscreen ? "is-active" : undefined}
          onClick={() => setFullscreen(!fullscreen)}
        >
          {fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
        </Button>
      </Tooltip>
      <Tooltip title="收起工作面">
        <Button type="text" size="small" aria-label="收起工作面" className="is-active" onClick={onCollapse}>
          <IconDockPanel />
        </Button>
      </Tooltip>
    </>
  );
}