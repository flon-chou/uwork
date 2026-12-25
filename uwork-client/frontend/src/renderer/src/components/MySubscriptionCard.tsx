import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Switch, Tag } from "antd";
import { billingCycleLabel, subscriptionStatusLabel } from "../copy/labels";
import { formatDate } from "../format/datetime";
import { useSubscription } from "../queries/billing";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { DangerButton } from "./ui/DangerButton";
import {
  SettingsCard,
  SettingsRow,
  SettingsSkeletonRows,
} from "./settings/SettingsLayout";

export function MySubscriptionCard({ onChoosePlan, onShowOrders }: { onChoosePlan?: () => void; onShowOrders?: () => void }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const { data, isLoading, isError, refetch } = useSubscription();
  const actionGroup = (primaryLabel: string) => (
    <div className="uw-subscription-actions">
      <Button onClick={onShowOrders}>购买记录</Button>
      <Button type="primary" onClick={onChoosePlan}>{primaryLabel}</Button>
    </div>
  );

  if (isLoading || (data === undefined && !isError)) {
    return (
      <SettingsCard header={{ title: "当前套餐" }}>
        <SettingsSkeletonRows rows={2} />
      </SettingsCard>
    );
  }
  if (isError) {
    return (
      <SettingsCard header={{ title: "当前套餐" }}>
        <SettingsRow
          title="订阅读取失败"
          control={<Button onClick={() => void refetch()}>重试</Button>}
        />
      </SettingsCard>
    );
  }
  if (data === null) {
    return (
      <SettingsCard
        data-testid="subscription-empty"
        header={{ title: "当前套餐", action: actionGroup("选择套餐") }}
      >
        <SettingsRow
          title="暂无订阅"
          description="体验套餐用尽或到期后可转正式。"
        />
      </SettingsCard>
    );
  }

  const toggleAutoRenew = async (enabled: boolean) => {
    const result = await window.uwork.billing.setAutoRenew(enabled);
    if (result.status === 200) await refetch();
    else message.error("自动续费设置失败，请重试");
  };
  const cancel = async () => {
    const result = await window.uwork.billing.cancelSubscription();
    if (result.status === 200) {
      message.success("已退订，权益保留至当前周期结束");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountKey(accountId, "subscription") }),
        queryClient.invalidateQueries({ queryKey: accountKey(accountId, "balance") }),
        queryClient.invalidateQueries({ queryKey: accountKey(accountId, "ledger") }),
      ]);
    } else {
      message.error("退订失败，请重试");
    }
  };

  const actionLabel = data.status === "active"
    ? "升级或续费"
    : data.status === "past_due"
      ? "恢复续订"
      : "重新购买";

  return (
    <SettingsCard
      data-testid="my-subscription"
      header={{ title: "当前套餐", action: actionGroup(actionLabel) }}
    >
      <SettingsRow title="套餐" control={<span>{data.name}</span>} />
      <SettingsRow title="周期" control={<span>{billingCycleLabel(data.billing_cycle)}</span>} />
      <SettingsRow title="价格" control={<span>{data.currency} {data.price.toFixed(2)}</span>} />
      <SettingsRow
        title="快照积分"
        control={<span>{data.credits_included}（赠送 {data.bonus_credits}）</span>}
      />
      <SettingsRow
        title="积分有效期"
        control={<span>{data.validity_days == null ? "长期有效" : `${data.validity_days} 天`}</span>}
      />
      <SettingsRow title="到期" control={<span>{formatDate(data.period_end)}</span>} />
      <SettingsRow
        title="状态"
        control={(
          <Tag color={data.status === "active" ? "success" : data.status === "past_due" ? "warning" : "default"}>
            {subscriptionStatusLabel(data.status)}
          </Tag>
        )}
      />
      {data.status === "active" && (
        <SettingsRow
          title="自动续费"
          description="关闭后权益保留至到期日，可到期重购任意档位"
          control={(
            <Switch
              aria-label="自动续费"
              checked={data.auto_renew}
              onChange={(checked) => void toggleAutoRenew(checked)}
            />
          )}
        />
      )}
      {(data.status === "active" || data.status === "past_due") && (
        <SettingsRow
          title="退订"
          description="退订后权益保留至当前周期结束，到期停用；不支持退款。"
          control={(
            <DangerButton
              size="small"
              confirmTitle="确认退订"
              confirmDescription="退订后权益保留至当前周期结束，到期停用；不支持退款。"
              okText="确认退订"
              onConfirm={cancel}
            >
              退订
            </DangerButton>
          )}
        />
      )}
    </SettingsCard>
  );
}
