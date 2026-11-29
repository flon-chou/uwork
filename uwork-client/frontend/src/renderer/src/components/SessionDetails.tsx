import { Descriptions, Popover, Tag } from "antd";
import type { ReactNode } from "react";
import type { SidebarSessionView } from "../api";
import { DEFAULT_SPACE_LABEL, sessionStatusLabel } from "../copy/labels";
import { formatDateTime, relativeTime } from "../format/datetime";

export interface SessionDetailsProps {
  session: SidebarSessionView;
  spaceName?: string;
  children: ReactNode;
}

export function SessionDetails({ session, spaceName, children }: SessionDetailsProps) {
  const content = (
    <Descriptions size="small" column={1} items={[
      { key: "title", label: "标题", children: session.name || "未命名会话" },
      { key: "updated", label: "更新时间", children: `${formatDateTime(session.updated_at)}（${relativeTime(session.updated_at)}）` },
      { key: "model", label: "模型", children: session.model || "未知" },
      { key: "status", label: "状态", children: <Tag>{sessionStatusLabel(session.status)}</Tag> },
      { key: "space", label: "所属空间", children: spaceName ?? DEFAULT_SPACE_LABEL },
    ]} />
  );
  return (
    <Popover content={content} title="会话详情" trigger={["hover", "focus"]} placement="right">
      <span className="uw-session-details-trigger" tabIndex={0}>{children}</span>
    </Popover>
  );
}
