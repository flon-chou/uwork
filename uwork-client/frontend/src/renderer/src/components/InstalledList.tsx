import { AppstoreOutlined, EllipsisOutlined } from "@ant-design/icons";
import { Button, Dropdown, Empty, Switch, Typography, type MenuProps } from "antd";
import type { ReactNode } from "react";

export interface InstalledListItem {
  key: string;
  title: string;
  description?: string;
  enabled?: boolean;
  icon?: ReactNode;
}

export function InstalledList({ items, onToggle, actionsFor }: {
  items: InstalledListItem[];
  onToggle?: (item: InstalledListItem, enabled: boolean) => void;
  actionsFor: (item: InstalledListItem) => MenuProps["items"];
}) {
  return (
    <div className="uw-installed-list" role="list">
      {items.map((item) => (
        <div key={item.key} role="listitem" className="uw-model-row">
          <span className="uw-model-row-icon" aria-hidden="true">{item.icon ?? <AppstoreOutlined />}</span>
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
      {items.length === 0 && <Empty description="暂无内容" />}
    </div>
  );
}
