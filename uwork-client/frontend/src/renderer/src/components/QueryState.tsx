import { Button, Empty, Skeleton, Typography } from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";

export interface QueryStateProps<T> {
  query: UseQueryResult<T, Error>;
  empty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
}

export function QueryState<T>({ query, empty, children }: QueryStateProps<T>) {
  if (query.isPending) return <Skeleton active paragraph={{ rows: 3 }} />;
  if (query.isError) return (
    <div role="alert" className="uw-query-state">
      <Typography.Text type="danger">{query.error.message}</Typography.Text>
      <Button size="small" onClick={() => void query.refetch()}>重试</Button>
    </div>
  );
  if (query.data === undefined || empty?.(query.data)) return <Empty description="暂无内容" />;
  return <>{children(query.data)}</>;
}
