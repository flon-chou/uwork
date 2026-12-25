import { EllipsisOutlined } from "@ant-design/icons";
import { Button, Dropdown, Switch, Typography, type MenuProps } from "antd";
import type { ReactNode } from "react";
import { SettingsEmpty } from "./settings/SettingsLayout";

export interface InstalledListItem {
  key: string;
  title: string;
  description?: string;
  enabled?: boolean;
  /** 调用方必须显式提供图标（能力行＝四类默认 SVG/资产，专家行＝专家图标；不再内建 AntD 兜底）。 */
  icon: ReactNode;
}

export function InstalledList({ items, onToggle, actionsFor, emptyText = "暂无内容", emptyAction }: {
  items: InstalledListItem[];
  onToggle?: (item: InstalledListItem, enabled: boolean) => void;
  actionsFor: (item: InstalledListItem) => MenuProps["items"];
  emptyText?: ReactNode;
  emptyAction?: ReactNode;
}) {
  return (
    <div className="uw-installed-list" role="list">
      {items.map((item) => (
        <div key={item.key} role="listitem" className="uw-model-row">
          <span className="uw-model-row-icon" aria-hidden="true">{item.icon}</span>
          <div className="uw-model-row-main">
            <span className="uw-model-row-name">{item.title}</span>
            {item.description && <Typography.Text type="secondary" ellipsis>{item.description}</Typography.Text>}
          </div>
          {onToggle && item.enabled !== undefined && (
            <Switch
              size="small"
              aria-label={`启用 ${item.title}`}
              checked={item.enabled}
              onChange={(enabled) => onToggle(item, enabled)}
            />
          )}
          <Dropdown trigger={["click"]} menu={{ items: actionsFor(item) }}>
            <Button size="small" type="text" icon={<EllipsisOutlined />} aria-label={`操作 ${item.title}`} />
          </Dropdown>
        </div>
      ))}
      {items.length === 0 && <SettingsEmpty action={emptyAction}>{emptyText}</SettingsEmpty>}
    </div>
  );
}
