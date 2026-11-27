import { Empty, Listy, Skeleton } from "antd";
import type { ReactNode } from "react";

export interface DataListProps<T> {
  items: T[];
  rowKey: keyof T | ((item: T) => React.Key);
  render: (item: T) => ReactNode;
  loading?: boolean;
  empty?: ReactNode;
}

export function DataList<T>({ items, rowKey, render, loading = false, empty = "暂无内容" }: DataListProps<T>) {
  if (loading) return <div role="status" aria-label="加载中"><Skeleton active paragraph={{ rows: 3 }} /></div>;
  if (items.length === 0) return <Empty description={empty} />;
  return <Listy items={items} rowKey={rowKey} virtual={false} itemRender={render} />;
}
