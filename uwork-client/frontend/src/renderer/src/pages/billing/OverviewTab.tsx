import { Alert, Button, Card, Empty, Progress, Tag, Typography } from "antd";
import { Link } from "react-router";
import { ceilCredits, type BalanceView } from "../../api";
import { useBalance } from "../../queries/billing";
import { QueryState } from "../../components/QueryState";
import { ledgerSourceLabel } from "../../copy/labels";
import { formatDate, parseTimestamp } from "../../format/datetime";
import { sourceGroupLabel } from "../../billingFilters";

function rawAmount(value: string | number | undefined): number {
  return value === undefined ? 0 : Number(value);
}

/** 概览（US-CLI-203）：余额与来源分组概览——剩余比例统一、合计先按原始精度分组汇总再展示。 */
export function OverviewTab() {
  const balance = useBalance();
  const exhausted = balance.data !== undefined && ceilCredits(balance.data.balance) === 0;
  return (
    <div className="uw-billing-overview">
      <QueryState query={balance}>{(data: BalanceView) => (
        <>
          <Card title="额度资源" data-testid="balance-overview">
            <div className="uw-billing-balance">
              <span className="uw-stat-label">当前余额</span>
              <span className="uw-stat-value" data-testid="balance-total">{ceilCredits(data.balance)}</span>
              <span className="uw-stat-label">积分</span>
              <Typography.Text type="secondary" data-testid="balance-precise">
                精确余额 {rawAmount(data.balance).toFixed(4)}
              </Typography.Text>
            </div>
            {(data.source_groups ?? []).length > 0 && (
              <div className="uw-billing-source-groups" data-testid="balance-source-groups">
                {(data.source_groups ?? []).map((group) => {
                  const amount = rawAmount(group.amount);
                  const remaining = rawAmount(group.remaining);
                  const percent = amount > 0 ? Math.min(100, Math.max(0, Math.round((remaining / amount) * 100))) : 0;
                  const expiries = data.lots
                    .filter((lot) => (lot.source_group ?? "other") === group.source_group
                      && Number(lot.remaining) > 0 && lot.expires_at !== null)
                    .map((lot) => lot.expires_at as string)
                    .sort();
                  const nearest = expiries[0];
                  return (
                    <div key={group.source_group} className="uw-billing-source-group"
                      data-testid={`source-group-${group.source_group}`}>
                      <div className="uw-billing-source-head">
                        <Tag>{sourceGroupLabel(group.source_group)}</Tag>
                        <Typography.Text>
                          已发放 {ceilCredits(group.amount)} · 剩余 {ceilCredits(group.remaining)} 积分
                          （{group.lot_count} 个批次）
                        </Typography.Text>
                        <Typography.Text type="secondary">
                          {nearest === undefined ? "长期有效" : `最近到期 ${formatDate(nearest)}`}
                        </Typography.Text>
                      </div>
                      {amount > 0 && (
                        <Progress percent={percent} showInfo={false} size="small"
                          aria-label={`${sourceGroupLabel(group.source_group)}剩余比例`} />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {data.lots.length === 0 ? <Empty description="暂无有效积分批次" /> : data.lots.map((lot) => (
              <div className="uw-credit-lot" key={lot.lot_id} data-testid={`lot-card-${lot.lot_id}`}>
                <div>
                  <Tag>{ledgerSourceLabel(lot.source)}</Tag>
                  {lot.exhausted === true && <Tag>已用尽</Tag>}
                  <Typography.Text>剩余 {ceilCredits(lot.remaining)} 积分</Typography.Text>
                  {lot.amount !== undefined && (
                    <Typography.Text type="secondary">（合计 {ceilCredits(lot.amount)}）</Typography.Text>
                  )}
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
            <Typography.Paragraph type="secondary">
              可升级或续费套餐获得更多积分，用于后续模型与工具调用；不提供单独购买积分。
            </Typography.Paragraph>
            <Link to="/settings/billing?tab=plans"><Button type="primary">选择套餐</Button></Link>
          </Card>
        </>
      )}</QueryState>
      {balance.data?.lots.some((lot) => lot.source === "trial") && !exhausted && <Alert data-testid="trial-conversion" className="uw-billing-alert" type="info" title="体验套餐进行中" description="体验积分用尽或到期后可转正式，历史会话保留。" />}
      {exhausted && <Alert data-testid="exhausted-guide" className="uw-billing-alert" type="warning" title="积分已用尽或已到期，发送新消息将被拦截"
        description="历史会话仍可完整回看；购买正式套餐后可继续发送新消息。" action={<Link to="/settings/billing?tab=plans">购买正式套餐</Link>} />}
    </div>
  );
}
