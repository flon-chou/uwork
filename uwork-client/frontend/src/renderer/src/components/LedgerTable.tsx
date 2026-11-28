/**
 * 消费明细表（T-d04；US-CLI-43⑨）：GET /api/v1/me/ledger 流水分页——
 * 类型区分（发放/消费/过期/调整；平台尾差单列不混入消费）、precision 精度标注
 * （在途估算/最终实测）、展示层整数向上取整（§5.2.1，不改账本精度）、
 * 事件外调用单列（ref_type 映射辅助调用：记忆整理/压缩/标题/嵌入/重排/转写）。
 * Chat 页轮次消耗尾部＝同一 reply_id 结算批次口径（泳道 a Chat.tsx 挂接：
 * <RoundCostTail replyId=… /> 形态由统筹接线，本表承担明细页半边）。
 */

import { useState, type HTMLAttributes } from "react";
import { Alert, Button, Pagination, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ceilCredits, type LedgerEntryView, type LedgerView } from "../api";
import { ledgerRefLabel, ledgerTypeLabel } from "../copy/labels";
import { formatDateTime } from "../format/datetime";
import { useLedger } from "../queries/billing";

const TYPE_COLORS: Record<string, string> = {
  grant: "success", consume: "blue", expire: "default", adjust: "purple", platform_covered: "orange",
};

function typeTag(entry: LedgerEntryView) {
  return <Tag color={TYPE_COLORS[entry.type]}>{ledgerTypeLabel(entry.type)}</Tag>;
}

function precisionTag(entry: LedgerEntryView) {
  return entry.precision === "estimated" ? (
    <Tag color="processing">在途估算</Tag>
  ) : (
    <Tag>最终实测</Tag>
  );
}

const COLUMNS: ColumnsType<LedgerEntryView> = [
  {
    title: "时间",
    dataIndex: "occurred_at",
    key: "occurred_at",
    render: (v: string) => formatDateTime(v),
    width: 170,
  },
  { title: "类型", dataIndex: "type", key: "type", render: (_: unknown, e: LedgerEntryView) => typeTag(e) },
  {
    title: "积分",
    dataIndex: "credits",
    key: "credits",
    render: (v: string) => {
      const ceil = ceilCredits(v);
      return <Typography.Text type={ceil < 0 ? undefined : "success"}>{ceil}</Typography.Text>;
    },
  },
  {
    title: "精度",
    dataIndex: "precision",
    key: "precision",
    render: (_: unknown, e: LedgerEntryView) => precisionTag(e),
  },
  {
    title: "说明",
    key: "aux",
    render: (_: unknown, e: LedgerEntryView) => {
      return <Typography.Text type="secondary">{ledgerRefLabel(e.ref_type)}</Typography.Text>;
    },
  },
];

export function RoundCostTail() {
  return <a className="uw-round-cost" href="/billing?tab=usage">消耗明细</a>;
}

export function LedgerTable({ initialData }: { initialData?: LedgerView }) {
  const [page, setPage] = useState(0);
  const { data: fetched, isLoading, isError, refetch } = useLedger(page, 20);
  if (isError && initialData === undefined) {
    return <Alert type="error" showIcon title="消费明细读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />;
  }
  const data = fetched ?? initialData;
  return (
    <div data-testid="ledger-table">
      <Table
        loading={isLoading}
        size="small"
        rowKey={(entry) => `${entry.lot_id ?? entry.ref_id}-${entry.ref_type}-${entry.ref_id}-${entry.type}-${entry.occurred_at}-${entry.credits}-${entry.precision}`}
        columns={COLUMNS}
        dataSource={data?.items ?? []}
        pagination={false}
        onRow={(entry) =>
          ({
            "data-testid": `ledger-row-${entry.ref_id}-${entry.ref_type}`,
          }) as HTMLAttributes<HTMLElement>
        }
      />
      <Pagination current={(data?.page ?? page) + 1} pageSize={data?.size ?? 20} total={data?.total ?? 0}
        size="small" showSizeChanger={false} onChange={(next) => setPage(next - 1)} />
      <Typography.Paragraph type="secondary" className="uw-ledger-note">
        共 {data?.total ?? 0} 条（第 {(data?.page ?? 0) + 1} 页）；积分展示为整数向上取整（账本保留四位小数精度）；
        平台尾差由平台承担，不占用你的积分。
      </Typography.Paragraph>
    </div>
  );
}
