import { Alert, Button, Card, Empty, Progress, Tag, Typography } from "antd";
import { Link } from "react-router";
import { ceilCredits, type BalanceView } from "../../api";
import { useBalance, useLedger, useSubscription } from "../../queries/billing";
import { QueryState } from "../../components/QueryState";
import { LedgerTable } from "../../components/LedgerTable";
import { ledgerSourceLabel, subscriptionStatusLabel } from "../../copy/labels";
import { formatDate, parseTimestamp } from "../../format/datetime";

export function UsageTab() {
  const balance = useBalance();
  const subscription = useSubscription();
  const ledger = useLedger(0, 20);
  const exhausted = balance.data !== undefined && ceilCredits(balance.data.balance) === 0;
  return (
    <div className="uw-billing-usage">
      <QueryState query={balance}>{(data: BalanceView) => (
        <>
          <Card title="额度资源">
            <div className="uw-billing-balance">
              <span className="uw-stat-label">当前余额</span>
              <span className="uw-stat-value">{ceilCredits(data.balance)}</span>
              <span className="uw-stat-label">积分</span>
            </div>
            {data.lots.length === 0 ? <Empty description="暂无有效积分批次" /> : data.lots.map((lot) => (
              <div className="uw-credit-lot" key={lot.lot_id} data-testid={`lot-card-${lot.lot_id}`}>
                <div>
                  <Tag>{ledgerSourceLabel(lot.source)}</Tag>
                  <Typography.Text>剩余 {ceilCredits(lot.remaining)} 积分</Typography.Text>
                </div>
                {lot.expires_at !== null && (() => {
                  const expires = parseTimestamp(lot.expires_at)?.getTime() ?? 0;
                  const remaining = Math.max(0, Math.ceil((expires - Date.now()) / 86400000));
                  return <Typography.Text type="secondary">{formatDate(lot.expires_at)} 到期{expires - Date.now() <= 7 * 86400000 ? ` · ${remaining} 天后到期` : ""}</Typography.Text>;
                })()}
              </div>
            ))}
          </Card>
          <Card title="获取更多积分" className="uw-billing-card">
            <Typography.Paragraph type="secondary">可升级套餐或购买资源包，更多积分用于后续模型与工具调用。</Typography.Paragraph>
            <Link to="/settings/billing?tab=plans"><Button type="primary">升级套餐</Button></Link>
          </Card>
        </>
      )}</QueryState>
      <QueryState query={subscription}>{(data) => data === null ? null : (
        <Alert className="uw-billing-alert" type="info" title={`${data.name} · ${subscriptionStatusLabel(data.status)}`}
          description={`周期至 ${formatDate(data.period_end)}${data.auto_renew ? "，已开启自动续费" : ""}`} />
      )}</QueryState>
      {balance.data?.lots.some((lot) => lot.source === "trial") && !exhausted && <Alert data-testid="trial-conversion" className="uw-billing-alert" type="info" title="体验套餐进行中" description="体验积分用尽或到期后可转正式，历史会话保留。" />}
      {exhausted && <Alert data-testid="exhausted-guide" className="uw-billing-alert" type="warning" title="积分已用尽或已到期，发送新消息将被拦截"
        description="历史会话仍可完整回看；购买套餐或补充资源包后可继续发送新消息。" action={<Link to="/settings/billing?tab=plans">购买正式套餐</Link>} />}
      <Card title="积分记录" className="uw-billing-card">
        <QueryState query={ledger} empty={(data) => data.items.length === 0}>
          {(data) => <LedgerTable initialData={data} />}
        </QueryState>
      </Card>
    </div>
  );
}
