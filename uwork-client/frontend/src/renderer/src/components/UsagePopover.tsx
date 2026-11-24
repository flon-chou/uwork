import { useQuery } from "@tanstack/react-query";
import { Button, Popover, Space, Typography } from "antd";
import { Link } from "react-router";
import type { BalanceView, LedgerView, PublicPlanView } from "../api";
import type { SubscriptionView } from "../subscription";
import { buildUsageSummary } from "../billingUsage";

export function UsagePopover() {
  const balance = useQuery({
    queryKey: ["billing-balance"],
    queryFn: async (): Promise<BalanceView> => {
      const result = await window.uwork.billing.balance();
      if (result.status !== 200) throw new Error("余额读取失败");
      return result.body as unknown as BalanceView;
    },
  });
  const subscription = useQuery({
    queryKey: ["me-subscription"],
    queryFn: async (): Promise<SubscriptionView | null> => {
      const result = await window.uwork.billing.subscription();
      if (result.status === 404) return null;
      if (result.status !== 200) throw new Error("订阅读取失败");
      return result.body as unknown as SubscriptionView;
    },
  });
  const plans = useQuery({
    queryKey: ["billing-plans"], staleTime: 60_000,
    queryFn: async (): Promise<PublicPlanView[]> => {
      const result = await window.uwork.billing.plans();
      if (result.status !== 200) throw new Error("套餐读取失败");
      return result.body as unknown as PublicPlanView[];
    },
  });
  const ledger = useQuery({
    queryKey: ["me-ledger"], staleTime: 30_000,
    queryFn: async (): Promise<LedgerView> => {
      const result = await window.uwork.billing.ledger();
      if (result.status !== 200) throw new Error("流水读取失败");
      return result.body as unknown as LedgerView;
    },
  });
  const summary = buildUsageSummary(balance.data, subscription.data, plans.data, ledger.data);
  const failed = balance.isError || subscription.isError || plans.isError || ledger.isError;
  const retry = () => {
    void balance.refetch();
    void subscription.refetch();
    void plans.refetch();
    void ledger.refetch();
  };
  const content = (
    <div className="uw-usage-popover" aria-label="我的用量摘要">
      <Typography.Title level={5}>我的用量</Typography.Title>
      {failed ? (
        <Space direction="vertical">
          <Typography.Text type="danger">用量读取失败</Typography.Text>
          <Button size="small" onClick={retry}>重试</Button>
        </Space>
      ) : !summary.available ? (
        <Typography.Text type="secondary">用量加载中…</Typography.Text>
      ) : (
        <Space direction="vertical">
          <Typography.Text>总额 <strong>{summary.total}</strong> 积分</Typography.Text>
          <Typography.Text>套餐额度 {summary.plan_credits ?? "暂不可归因"}</Typography.Text>
          <Typography.Text>资源包 {summary.resource_pack ?? "暂不可归因"}</Typography.Text>
          {summary.expires_at !== null && <Typography.Text type="secondary">到期 {summary.expires_at.slice(0, 10)}</Typography.Text>}
          <Link to="/billing">查看详情</Link>
        </Space>
      )}
    </div>
  );
  return (
    <Popover content={content} title="用量" trigger="click" placement="topRight">
      <button type="button" className="uw-usage-link" aria-label="我的用量">用量</button>
    </Popover>
  );
}
