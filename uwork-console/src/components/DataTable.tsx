// DataTable（console-ui.md §6）：标准表格薄装配——行高 48（middle）/40（small）两档、
// 表头 colorFillAlter、sticky 头、仅悬停高亮无斑马、标题列省略、标准分页、精简空态。

import {Empty, Table} from 'antd';
import type {TableProps} from 'antd';
import type {GetRowKey} from 'antd/es/table/interface';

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
}: {
  columns: TableProps<T>['columns'];
  dataSource?: readonly T[] | undefined;
  rowKey?: string | GetRowKey<T>;
  loading?: boolean;
  /** 密度档：default=行高48（middle）/compact=行高40（small），§3.6 */
  size?: 'default' | 'compact' | Size;
  pagination?: TableProps<T>['pagination'];
  expandable?: TableProps<T>['expandable'];
  emptyText?: string;
}) {
  const tableSize: Size = size === 'small' || size === 'compact' ? 'small' : 'middle';
  return (
    <Table<T>
      size={tableSize}
      sticky
      columns={columns}
      dataSource={dataSource}
      rowKey={rowKey}
      loading={loading}
      pagination={pagination ?? false}
      expandable={expandable}
      locale={{emptyText: <Empty description={emptyText ?? '暂无数据'} />}}
    />
  );
}
