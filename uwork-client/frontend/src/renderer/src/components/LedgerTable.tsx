/**
 * 消费明细表（T-d04；US-CLI-43⑨）：GET /api/v1/me/ledger 流水分页——
 * 类型区分（发放/消费/过期/调整；平台尾差单列不混入消费）、precision 精度标注
 * （在途估算/最终实测）、展示层整数向上取整（§5.2.1，不改账本精度）、
 * 事件外调用单列（ref_type 映射辅助调用：记忆整理/压缩/标题/嵌入/重排/转写）。
 * Chat 页轮次消耗尾部＝同一 reply_id 结算批次口径（泳道 a Chat.tsx 挂接：
 * <RoundCostTail replyId=… /> 形态由统筹接线，本表承担明细页半边）。
 */

import type React from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ceilCredits, type LedgerEntryView, type LedgerView } from "../api";

const TYPE_TAGS: Record<string, { label: string; color: string }> = {
  grant: { label: "发放", color: "green" },
  consume: { label: "消费", color: "blue" },
  expire: { label: "过期", color: "default" },
  adjust: { label: "调整", color: "purple" },
  platform_covered: { label: "平台尾差", color: "orange" },
};

/** 辅助调用（事件外）来源映射（§5.4.3 D-19：source=compaction/memory/title/…）。 */
const AUX_LABELS: Record<string, string> = {
  memory: "记忆整理",
  compaction: "上下文压缩",
  title: "标题生成",
  embedding: "文档嵌入",
  rerank: "结果重排",
  asr: "语音转写",
};

function typeTag(entry: LedgerEntryView) {
  const meta = TYPE_TAGS[entry.type];
  if (meta === undefined) return entry.type;
  return <Tag color={meta.color}>{meta.label}</Tag>;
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
    render: (v: string) => v.replace("T", " ").slice(0, 19),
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
      const aux = AUX_LABELS[e.ref_type];
      if (aux !== undefined) {
        return (
          <Typography.Text type="secondary">含{aux}（事件外调用单列）</Typography.Text>
        );
      }
      return <Typography.Text type="secondary">{e.ref_type}</Typography.Text>;
    },
  },
];

export function RoundCostTail({ replyId }: { replyId: string }) {
  const { data, isError } = useQuery({
    queryKey: ["me-ledger"], staleTime: 5_000,
    queryFn: async (): Promise<LedgerView> => {
      const result = await window.uwork.billing.ledger();
      if (result.status !== 200) throw new Error("流水读取失败");
      return result.body as unknown as LedgerView;
    },
  });
  if (isError) return <Typography.Text type="danger">本轮消耗读取失败</Typography.Text>;
  const entries = (data?.items ?? []).filter((entry) =>
    entry.ref_id === replyId && entry.type === "consume");
  if (entries.length === 0) return <span className="uw-round-cost">本轮消耗结算中</span>;
  const total = entries.reduce((acc, entry) => acc + Math.abs(Number(entry.credits)), 0);
  return <span className="uw-round-cost">本轮消耗 {ceilCredits(total)} 积分</span>;
}

export function LedgerTable() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["me-ledger"],
    staleTime: 30_000,
    queryFn: async (): Promise<LedgerView> => {
      const result = await window.uwork.billing.ledger();
      if (result.status !== 200) throw new Error("流水读取失败");
      return result.body as unknown as LedgerView;
    },
  });
  if (isError) {
    return <Alert type="error" showIcon title="消费明细读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />;
  }
  return (
    <div data-testid="ledger-table">
      <Table
        loading={isLoading}
        size="small"
        rowKey={(entry) => `${entry.lot_id ?? entry.ref_id}-${entry.ref_type}-${entry.ref_id}-${entry.type}`}
        columns={COLUMNS}
        dataSource={data?.items ?? []}
        pagination={false}
        onRow={(entry) =>
          ({
            "data-testid": `ledger-row-${entry.ref_id}-${entry.ref_type}`,
          }) as React.HTMLAttributes<HTMLElement>
        }
      />
      <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
        共 {data?.total ?? 0} 条（第 {(data?.page ?? 0) + 1} 页）；积分展示为整数向上取整（账本保留四位小数精度）；
        平台尾差由平台承担，不占用你的积分。
      </Typography.Paragraph>
    </div>
  );
}
