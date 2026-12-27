import { Listy, Skeleton } from "antd";
import type { ReactNode } from "react";
import { SettingsEmpty } from "../settings/SettingsLayout";

export interface DataListProps<T> {
  items: T[];
  rowKey: keyof T | ((item: T) => React.Key);
  render: (item: T) => ReactNode;
  loading?: boolean;
  empty?: ReactNode;
  className?: string;
  itemClassName?: string;
}

export function DataList<T>({
  items, rowKey, render, loading = false, empty = "暂无内容", className, itemClassName,
}: DataListProps<T>) {
  if (loading) return <div role="status" aria-label="加载中"><Skeleton active paragraph={{ rows: 3 }} /></div>;
  if (items.length === 0) return <SettingsEmpty>{empty}</SettingsEmpty>;
  return (
    <Listy
      items={items}
      rowKey={rowKey}
      virtual={false}
      itemRender={render}
      className={className}
      classNames={itemClassName === undefined ? undefined : { item: itemClassName }}
    />
  );
}
