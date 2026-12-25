import { useEffect, useMemo, type HTMLAttributes } from "react";
import { Alert, Button, Input, Pagination, Select, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { Link, useSearchParams } from "react-router";
import { ceilCredits, type RoundUsageItemView } from "../api";
import { useRounds, useSessionLookup } from "../queries/billing";
import { formatDateTime } from "../format/datetime";
import { SettingsEmpty } from "./settings/SettingsLayout";
import {
  BILLING_PAGE_SIZES,
  dateEndExclusiveIso,
  dateStartIso,
  parsePage,
  parseSize,
  roundKindLabel,
  roundPrecisionLabel,
} from "../billingFilters";

/** 结算轮用量分页（US-CLI-204）：金额取 batch 真源，模型/精度按本页批量关联，标题本机 lookup。 */
export function ConsumptionTable() {
  const [params, setParams] = useSearchParams();
  const page = parsePage(params.get("page"));
  const size = parseSize(params.get("size"));
  const fromDate = params.get("from");
  const toDate = params.get("to");
  const model = params.get("model") ?? "";
  const kind = params.get("kind") ?? "";
  const fromIso = dateStartIso(fromDate);
  const toIso = dateEndExclusiveIso(toDate);
  const rounds = useRounds({
    page: page - 1,
    size,
    from: fromIso,
    to: toIso,
    model_id: model,
    kind,
  });

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };

  const items = rounds.data?.items ?? [];
  const sessionIds = useMemo(
    () => [...new Set(items.map((item) => item.session_id ?? "").filter((id) => id !== ""))],
    [items],
  );
  const lookup = useSessionLookup(sessionIds);
  const lookups = lookup.data ?? {};

  // 刷新后越界页回最后有效页（不拿旧页数据冒充）
  useEffect(() => {
    if (rounds.data === undefined) return;
    const total = rounds.data.total;
    if (total <= 0) return;
    const lastPage = Math.max(1, Math.ceil(total / size));
    if (page > lastPage) update({ page: String(lastPage) });
  }, [rounds.data, page, size]);

  const columns: ColumnsType<RoundUsageItemView> = [
    { title: "时间", dataIndex: "occurred_at", key: "occurred_at", width: 170, render: (value: string) => formatDateTime(value) },
    {
      title: "任务",
      key: "task",
      render: (_: unknown, item: RoundUsageItemView) => {
        if (item.session_id === null || item.session_id === "") {
          return <Typography.Text type="secondary">未关联任务</Typography.Text>;
        }
        const found = lookups[item.session_id];
        if (found !== undefined) {
          return <Link to={`/chat/${found.session_id}/${found.agent_id}`}>{found.title || "未命名会话"}</Link>;
        }
        return <Typography.Text type="secondary">该会话不在本机</Typography.Text>;
      },
    },
    {
      title: "类型",
      dataIndex: "round_kind",
      key: "round_kind",
      render: (value: string) => <Tag>{roundKindLabel(value)}</Tag>,
    },
    { title: "状态", dataIndex: "status", key: "status" },
    {
      title: "模型",
      dataIndex: "models",
      key: "models",
      render: (value: string[]) => value.length === 0
        ? <Typography.Text type="secondary">—</Typography.Text>
        : value.map((modelId) => <Tag key={modelId}>{modelId}</Tag>),
    },
    {
      title: "用户实扣",
      dataIndex: "settled_credits",
      key: "settled_credits",
      render: (value: string | number) => ceilCredits(value),
    },
    {
      title: "平台承担",
      dataIndex: "platform_covered_credits",
      key: "platform_covered_credits",
      render: (value: string | number) => ceilCredits(value),
    },
    {
      title: "精度",
      dataIndex: "precision_summary",
      key: "precision_summary",
      render: (value: string) => <Tag>{roundPrecisionLabel(value)}</Tag>,
    },
  ];

  return (
    <div data-testid="consumption-table">
      <div className="uw-billing-filters" role="search" aria-label="用量筛选">
        <label className="uw-billing-field">
          <span>开始日期</span>
          <input type="date" aria-label="开始日期" className="uw-billing-date"
            value={fromDate ?? ""} onChange={(event) => update({ from: event.target.value || null, page: "1" })} />
        </label>
        <label className="uw-billing-field">
          <span>结束日期</span>
          <input type="date" aria-label="结束日期" className="uw-billing-date"
            value={toDate ?? ""} onChange={(event) => update({ to: event.target.value || null, page: "1" })} />
        </label>
        <Input aria-label="模型筛选" placeholder="模型 ID"
          value={model} onChange={(event) => update({ model: event.target.value || null, page: "1" })} />
        <Select
          aria-label="轮类型筛选"
          value={kind}
          className="uw-billing-filter-select"
          options={[
            { value: "", label: "全部类型" },
            { value: "chat", label: "主轮" },
            { value: "auxiliary", label: "辅助轮" },
          ]}
          onChange={(value) => update({ kind: value || null, page: "1" })}
        />
        <Button onClick={() => update({
          from: null, to: null, model: null, kind: null, page: "1",
        })}>清除筛选</Button>
      </div>
      {rounds.isError && (
        <Alert type="error" showIcon title="轮次用量读取失败"
          action={<Button onClick={() => void rounds.refetch()}>重试</Button>} />
      )}
      {lookup.isError && (
        <Alert data-testid="lookup-error" type="warning" showIcon title="任务名暂不可用"
          description="费用与预算已保留，仅本机任务名关联失败。"
          action={<Button onClick={() => void lookup.refetch()}>重试</Button>} />
      )}
      <Table
        loading={rounds.isLoading}
        size="small"
        rowKey={(item) => item.reply_id}
        columns={columns}
        dataSource={rounds.isError ? [] : items}
        pagination={false}
        onRow={(item) => ({ "data-testid": `round-row-${item.reply_id}` }) as HTMLAttributes<HTMLElement>}
      />
      {!rounds.isLoading && !rounds.isError && items.length === 0 && (
        <SettingsEmpty>暂无结算轮用量</SettingsEmpty>
      )}
      <Pagination
        current={rounds.data?.page !== undefined ? rounds.data.page + 1 : page}
        pageSize={rounds.data?.size ?? size}
        total={rounds.data?.total ?? 0}
        size="small"
        showSizeChanger
        pageSizeOptions={BILLING_PAGE_SIZES.map(String)}
        onChange={(nextPage, nextSize) => update({ page: String(nextPage), size: String(nextSize) })}
      />
    </div>
  );
}
