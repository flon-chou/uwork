/**
 * 消费明细表（US-CLI-204）：GET /api/v1/me/ledger 流水分页——
 * from/to/type 过滤与稳定命名空间行键；展示层整数向上取整（%§5.2.1，不改账本精度）、
 * 精度标注（在途估算/最终实测）与平台尾差单列。
 */

import { useEffect, type HTMLAttributes } from "react";
import { Alert, Button, Select, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useSearchParams } from "react-router";
import type { LedgerEntryView } from "../api";
import { ledgerRefLabel, ledgerTypeLabel } from "../copy/labels";
import { formatDateTime } from "../format/datetime";
import { BillingCredit, BillingFilterBar, BillingPrecisionTag, BillingTableFooter } from "./BillingTableParts";
import { SettingsEmpty } from "./settings/SettingsLayout";
import { useLedger } from "../queries/billing";
import {
  dateEndExclusiveIso,
  dateStartIso,
  parsePage,
  parseSize,
} from "../billingFilters";

const COLUMNS: ColumnsType<LedgerEntryView> = [
  {
    title: "时间",
    dataIndex: "occurred_at",
    key: "occurred_at",
    render: (v: string) => formatDateTime(v),
    width: 170,
  },
  { title: "类型", dataIndex: "type", key: "type", render: (v: string) => <Tag>{ledgerTypeLabel(v)}</Tag> },
  {
    title: "积分",
    dataIndex: "credits",
    key: "credits",
    render: (v: string) => <BillingCredit value={v} />,
  },
  {
    title: "精度",
    dataIndex: "precision",
    key: "precision",
    render: (v: string) => <BillingPrecisionTag precision={v} />,
  },
  {
    title: "说明",
    key: "aux",
    render: (_: unknown, e: LedgerEntryView) => (
      <Typography.Text type="secondary">{ledgerRefLabel(e.ref_type)}</Typography.Text>
    ),
  },
];

export function LedgerTable() {
  const [params, setParams] = useSearchParams();
  const page = parsePage(params.get("page"));
  const size = parseSize(params.get("size"));
  const fromDate = params.get("from");
  const toDate = params.get("to");
  const type = params.get("type") ?? "";
  const query = {
    page: page - 1,
    size,
    from: dateStartIso(fromDate),
    to: dateEndExclusiveIso(toDate),
    type,
  };
  const { data, isLoading, isError, refetch } = useLedger(query);

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (data === undefined) return;
    if (data.total <= 0) return;
    const lastPage = Math.max(1, Math.ceil(data.total / size));
    if (page > lastPage) update({ page: String(lastPage) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, page, size]);

  if (isError) {
    return (
      <div data-testid="ledger-table">
        <Alert type="error" showIcon title="消费明细读取失败"
          action={<Button onClick={() => void refetch()}>重试</Button>} />
      </div>
    );
  }

  const items = data?.items ?? [];
  return (
    <div data-testid="ledger-table">
      <BillingFilterBar
        ariaLabel="账本筛选"
        from={fromDate}
        to={toDate}
        fromAriaLabel="账本开始日期"
        toAriaLabel="账本结束日期"
        onFromChange={(value) => update({ from: value, page: "1" })}
        onToChange={(value) => update({ to: value, page: "1" })}
        onClear={() => update({ from: null, to: null, type: null, page: "1" })}
      >
        <Select
          aria-label="账本类型筛选"
          value={type}
          className="uw-billing-filter-select"
          options={[
            { value: "", label: "全部类型" },
            { value: "grant", label: "发放" },
            { value: "consume", label: "消费" },
            { value: "expire", label: "过期" },
            { value: "adjust", label: "调整" },
            { value: "platform_covered", label: "平台尾差" },
          ]}
          onChange={(value) => update({ type: value || null, page: "1" })}
        />
      </BillingFilterBar>
      <Table
        loading={isLoading}
        size="small"
        rowKey={(entry) => entry.row_key ?? `${entry.lot_id ?? entry.ref_id}-${entry.ref_type}-${entry.ref_id}-${entry.type}-${entry.occurred_at}-${entry.credits}-${entry.precision}`}
        columns={COLUMNS}
        dataSource={items}
        pagination={false}
        onRow={(entry) =>
          ({
            "data-testid": `ledger-row-${entry.ref_id}-${entry.ref_type}`,
          }) as HTMLAttributes<HTMLElement>
        }
      />
      {!isLoading && items.length === 0 && <SettingsEmpty>暂无流水记录</SettingsEmpty>}
      <BillingTableFooter
        note="积分展示为整数向上取整（账本保留四位小数精度）；平台尾差由平台承担，不占用你的积分。"
        current={data?.page !== undefined ? data.page + 1 : page}
        pageSize={data?.size ?? size}
        total={data?.total ?? 0}
        onChange={(nextPage, nextSize) => update({ page: String(nextPage), size: String(nextSize) })}
      />
    </div>
  );
}
