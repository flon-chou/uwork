// DataTable（console-ui.md §6）：标准表格薄装配——行高 48（middle）/40（small）两档、
// 表头 colorFillAlter、sticky 头、仅悬停高亮无斑马、标题列省略、标准分页、精简空态。

import {Empty, Table} from 'antd';
import type {TableProps} from 'antd';
import type {GetRowKey} from 'antd/es/table/interface';
import type {ReactNode} from 'react';

type Size = 'middle' | 'small';

export function numericCell() {
  return {style: {fontVariantNumeric: 'tabular-nums' as const}};
}

export default function DataTable<T extends object>({
  columns,
  dataSource,
  rowKey,
  loading,
  size = 'middle',
  pagination,
  expandable,
  emptyText,
  scroll,
  rowClassName,
  onRow,
  sticky = true,
}: {
  columns: TableProps<T>['columns'];
  dataSource?: readonly T[] | undefined;
  rowKey?: string | GetRowKey<T>;
  loading?: boolean;
  /** 密度档：default=行高48（middle）/compact=行高40（small），§3.6 */
  size?: 'default' | 'compact' | Size;
  pagination?: TableProps<T>['pagination'];
  expandable?: TableProps<T>['expandable'];
  /** 空态文案或自定义空态节点（如筛选语境空态） */
  emptyText?: ReactNode;
  /** 宽表横向滚动由表格内部承担，主内容不再溢出（O3） */
  scroll?: TableProps<T>['scroll'];
  /** 行级样式回调（如告警行高亮） */
  rowClassName?: TableProps<T>['rowClassName'];
  /** 行级交互回调（点击、无障碍属性等） */
  onRow?: TableProps<T>['onRow'];
  /** 整页滚动时的吸顶表头；浮层内表格传 false（表头随浮层内容滚动，不脱离表格） */
  sticky?: boolean;
}) {
  const tableSize: Size = size === 'small' || size === 'compact' ? 'small' : 'middle';
  // 表格自带纵向滚动区时表头已固定在滚动容器内；此时不叠加吸顶，
  // 否则浮层内表头会脱离表格悬停在浮层内容上（列宽裁剪叠加时表头与表体错位）。
  const stickyEnabled = sticky && scroll?.y === undefined;
  return (
    <Table<T>
      size={tableSize}
      sticky={stickyEnabled}
      columns={columns}
      dataSource={dataSource}
      rowKey={rowKey}
      loading={loading}
      pagination={pagination ?? false}
      expandable={expandable}
      scroll={scroll}
      rowClassName={rowClassName}
      onRow={onRow}
      locale={{emptyText: <Empty description={emptyText ?? '暂无数据'} />}}
    />
  );
}
