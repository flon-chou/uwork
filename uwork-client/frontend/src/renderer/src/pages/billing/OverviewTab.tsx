import { Tag, Typography } from "antd";
import { ceilCredits, type BalanceView } from "../../api";
import { useBalance } from "../../queries/billing";
import {
  SettingsCard,
  SettingsEmpty,
  SettingsQueryState,
  SettingsSections,
} from "../../components/settings/SettingsLayout";
import { ledgerSourceLabel } from "../../copy/labels";
import { formatDate, parseTimestamp } from "../../format/datetime";
import { sourceGroupLabel } from "../../billingFilters";

function rawAmount(value: string | number | undefined): number {
  return value === undefined ? 0 : Number(value);
}

/** 概览（US-CLI-203）：来源分组行与批次明细——总余额只在顶部「积分」卡展示一次。 */
export function OverviewTab() {
  const balance = useBalance();
  const exhausted = balance.data !== undefined && ceilCredits(balance.data.balance) === 0;
  return (
    <div className="uw-billing-overview">
      <SettingsQueryState query={balance} skeletonRows={3}>
        {(data: BalanceView) => (
          <SettingsSections data-testid="balance-overview">
            {(data.source_groups ?? []).length > 0 && (
              <SettingsCard header={{ title: "来源分组" }}>
                <div className="uw-billing-source-groups">
                  {(data.source_groups ?? []).map((group) => {
                    const amount = rawAmount(group.amount);
                    const remaining = rawAmount(group.remaining);
                    const percent = amount > 0
                      ? Math.min(100, Math.max(0, Math.round((remaining / amount) * 100)))
                      : 0;
                    const expiries = data.lots
                      .filter((lot) => (lot.source_group ?? "other") === group.source_group
                        && Number(lot.remaining) > 0 && lot.expires_at !== null)
                      .map((lot) => lot.expires_at as string)
                      .sort();
                    const nearest = expiries[0];
                    return (
                      <div
                        key={group.source_group}
                        className="uw-billing-source-group"
                        data-testid={`source-group-${group.source_group}`}
                      >
                        <div className="uw-billing-source-head">
                          <div className="uw-billing-source-main">
                            <Tag>{sourceGroupLabel(group.source_group)}</Tag>
                            <Typography.Text>
                              已发放 {ceilCredits(group.amount)} · 剩余 {ceilCredits(group.remaining)} 积分
                              （{group.lot_count} 个批次）
                            </Typography.Text>
                          </div>
                          <Typography.Text type="secondary">
                            {nearest === undefined ? "长期有效" : `最近到期 ${formatDate(nearest)}`}
                          </Typography.Text>
                        </div>
                        {amount > 0 && (
                          <div
                            className="uw-settings-meter"
                            role="progressbar"
                            aria-label={`${sourceGroupLabel(group.source_group)}剩余比例`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent}
                          >
                            <span className="uw-settings-meter-fill" /* style-dynamic：剩余比例来自接口 */ style={{ width: `${percent}%` }} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </SettingsCard>
            )}
            <SettingsCard header={{ title: "批次明细" }}>
              {data.lots.length === 0 ? (
                <SettingsEmpty>暂无有效积分批次</SettingsEmpty>
              ) : data.lots.map((lot) => (
                <div className="uw-credit-lot" key={lot.lot_id} data-testid={`lot-card-${lot.lot_id}`}>
                  <div className="uw-credit-lot-main">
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
                    return (
                      <Typography.Text type="secondary">
                        {formatDate(lot.expires_at)} 到期{expires - Date.now() <= 7 * 86400000 ? ` · ${remaining} 天后到期` : ""}
                      </Typography.Text>
                    );
                  })()}
                </div>
              ))}
            </SettingsCard>
          </SettingsSections>
        )}
      </SettingsQueryState>
      {balance.data?.lots.some((lot) => lot.source === "trial") && !exhausted && (
        <p className="uw-settings-inline-note" data-testid="trial-conversion" role="status">
          体验套餐进行中：体验积分用尽或到期后可转正式，历史会话保留。
        </p>
      )}
      {exhausted && (
        <p className="uw-settings-inline-note uw-settings-warning-text" data-testid="exhausted-guide">
          积分已用尽或已到期，发送新消息将被拦截。历史会话仍可完整回看；购买正式套餐后可继续发送新消息。
        </p>
      )}
    </div>
  );
}
