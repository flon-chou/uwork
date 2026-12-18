/**
 * 会话详情悬浮卡：卡式配方（标题行＋相对时间、状态行、空间元信息行），
 * 替代原 Descriptions 标签值列表（2026-12 走查裁定：列表式过密）。
 * 模型不展示（2026-12 用户裁定：会话模型会变，展示即失真）；
 * 文字小一级、标题两行截断、浮层带阴影（2026-12 二次走查裁定，参考卡式阴影）；
 * 绝对时间不占版面，挂在 <time> 的 title 上悬停可见。
 */

import { FolderOutlined } from "@ant-design/icons";
import { Popover } from "antd";
import type { ReactNode } from "react";
import type { SidebarSessionView } from "../api";
import { DEFAULT_SPACE_LABEL, sessionStatusLabel } from "../copy/labels";
import { formatDateTime, relativeTime } from "../format/datetime";
import { SessionStatusMarker } from "./SessionStatusMarker";
import { statusMarkerOf } from "./sessionStatus";

export interface SessionDetailsProps {
  session: SidebarSessionView;
  spaceName?: string;
  children: ReactNode;
}

export function SessionDetails({ session, spaceName, children }: SessionDetailsProps) {
  const content = (
    <div className="uw-session-card">
      <div className="uw-session-card-head">
        <span className="uw-session-card-title">{session.name || "未命名会话"}</span>
        <time
          className="uw-session-card-time"
          dateTime={session.updated_at}
          title={formatDateTime(session.updated_at)}
        >
          {relativeTime(session.updated_at)}
        </time>
      </div>
      <div className="uw-session-card-body">
        <span className="uw-session-card-row">
          <SessionStatusMarker marker={statusMarkerOf(session.status)} />
          {sessionStatusLabel(session.status)}
        </span>
        <span className="uw-session-card-row">
          <FolderOutlined aria-hidden="true" />
          {spaceName ?? DEFAULT_SPACE_LABEL}
        </span>
      </div>
    </div>
  );
  return (
    <Popover content={content} trigger={["hover", "focus"]} placement="right" overlayClassName="uw-session-popover">
      <span className="uw-session-details-trigger" tabIndex={0}>{children}</span>
    </Popover>
  );
}
