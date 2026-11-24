import { DashboardOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Button, Popover, Typography } from "antd";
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
      <div className="uw-usage-head">
        <span className="uw-usage-title">我的用量</span>
        <Link to="/billing" className="uw-usage-more">查看详情</Link>
      </div>
      {failed ? (
        <div className="uw-usage-body">
          <Typography.Text type="danger">用量读取失败</Typography.Text>
          <Button size="small" onClick={retry}>重试</Button>
        </div>
      ) : !summary.available ? (
        <Typography.Text type="secondary">用量加载中…</Typography.Text>
      ) : (
        <div className="uw-usage-body">
          <div className="uw-usage-total">
            <span className="uw-stat-value">{summary.total}</span>
            <span className="uw-stat-label">积分</span>
          </div>
          <div className="uw-usage-row">
            <span>套餐内</span>
            <span className="uw-usage-row-val">{summary.plan_credits ?? "暂不可归因"}</span>
          </div>
          <div className="uw-usage-row">
            <span>资源包</span>
            <span className="uw-usage-row-val">{summary.resource_pack ?? "暂不可归因"}</span>
          </div>
          {summary.expires_at !== null && (
            <div className="uw-usage-row">
              <span>到期日</span>
              <span className="uw-usage-row-val">{summary.expires_at.slice(0, 10)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
  return (
    <Popover content={content} trigger="click" placement="topRight">
      <button type="button" className="uw-foot-usage" aria-label="我的用量" title="我的用量">
        <DashboardOutlined aria-hidden="true" />
      </button>
    </Popover>
  );
}
