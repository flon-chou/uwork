import { Button, Collapse, Skeleton, Typography } from "antd";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { queryErrorMessage } from "../copy/errors";
import { EmptyState } from "./ui/EmptyState";
import { SettingsEmpty } from "./settings/SettingsLayout";

export interface QueryStateProps<T> {
  query: UseQueryResult<T, Error>;
  empty?: (data: T) => boolean;
  children: (data: T) => ReactNode;
  /** 空态标题（Empty 主文案） */
  emptyTitle?: string;
  /** 空态说明（标题下的次要文字） */
  emptyDescription?: string;
  /** 空态动作（如「去市场安装」） */
  emptyAction?: ReactNode;
  /** 空态图标（提供时走页面级居中空态） */
  emptyIcon?: ReactNode;
  /** 空态刷新（默认渲染「刷新」按钮） */
  onRefresh?: () => void;
}

export function QueryState<T>({ query, empty, children, emptyTitle, emptyDescription, emptyAction, emptyIcon, onRefresh }: QueryStateProps<T>) {
  if (query.isPending) return (
    // 加载区暴露 aria-busy（C2）：壳层骨架切换不再静默
    <div aria-busy="true">
      <Skeleton active paragraph={{ rows: 3 }} />
    </div>
  );
  if (query.isError) return (
    // 产品文案为主标签（T14）；原始错误只进可展开技术详情
    <div role="alert" className="uw-query-state">
      <Typography.Text type="danger">{queryErrorMessage(query.error)}</Typography.Text>
      <Button size="small" onClick={() => void query.refetch()}>重试</Button>
      <Collapse
        size="small"
        items={[{
          key: "raw",
          label: "技术详情",
          children: <Typography.Text type="secondary" code>{query.error.message}</Typography.Text>,
        }]}
      />
    </div>
  );
  if (query.data === undefined || empty?.(query.data)) {
    const action = emptyAction === undefined && onRefresh === undefined ? undefined : (
      <>
        {emptyAction}
        {onRefresh && <Button size="small" onClick={onRefresh}>刷新</Button>}
      </>
    );
    if (emptyIcon !== undefined) {
      return (
        <EmptyState
          icon={emptyIcon}
          title={emptyTitle ?? "暂无内容"}
          description={emptyDescription}
          action={action}
        />
      );
    }
    return (
      <SettingsEmpty action={action}>
        {emptyTitle
          ? (
            <>
              {emptyTitle}
              {emptyDescription && (
                <Typography.Paragraph type="secondary" className="uw-empty-note">
                  {emptyDescription}
                </Typography.Paragraph>
              )}
            </>
          )
          : "暂无内容"}
      </SettingsEmpty>
    );
  }
  return <>{children(query.data)}</>;
}
