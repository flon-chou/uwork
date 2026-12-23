import { DashboardOutlined } from "@ant-design/icons";
import { Button, Popover, Typography } from "antd";
import { Link } from "react-router";
import type { BalanceView, LedgerView, PublicPlanView } from "../api";
import type { SubscriptionView } from "../subscription";
import { buildUsageSummary } from "../billingUsage";
import { useBalance, useLedger, usePlans, useSubscription } from "../queries/billing";

export function UsagePopover() {
  const balance = useBalance();
  const subscription = useSubscription();
  const plans = usePlans();
  const ledger = useLedger({ page: 0, size: 20 });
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
        <Link to="/settings/billing" className="uw-usage-more">查看详情</Link>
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
            <span>套餐积分</span>
            <span className="uw-usage-row-val">{summary.plan_credits ?? "暂不可归因"}</span>
          </div>
          <div className="uw-usage-row">
            <span>体验积分</span>
            <span className="uw-usage-row-val">{summary.trial_credits ?? "暂不可归因"}</span>
          </div>
          <div className="uw-usage-row">
            <span>其他来源</span>
            <span className="uw-usage-row-val">{summary.other_credits ?? "暂不可归因"}</span>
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
