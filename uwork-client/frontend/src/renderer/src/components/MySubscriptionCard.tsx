import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Space, Switch, Tag, Typography, message } from "antd";
import type { PublicPlanView } from "../api";
import { billingCycleLabel, subscriptionStatusLabel } from "../copy/labels";
import { formatDate } from "../format/datetime";
import { usePlans, useSubscription } from "../queries/billing";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { DangerButton } from "./ui/DangerButton";
import { PlanPurchaseFlow } from "./PlanPurchaseFlow";
import {
  cycleDays, remainingDays, upgradeDue, type SubscriptionView,
} from "../subscription";

export function MySubscriptionCard() {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const { data: plans, isLoading: plansLoading } = usePlans();
  const { data, isLoading, isError, refetch } = useSubscription();

  if (isLoading || plansLoading || (data === undefined && !isError)) return <Card title="我的套餐" loading className="uw-subscription-card" />;
  if (isError) {
    return (
      <Card title="我的套餐" className="uw-subscription-card">
        <Alert type="error" showIcon title="订阅读取失败" />
        <Button className="uw-subscription-danger" onClick={() => void refetch()}>重试</Button>
      </Card>
    );
  }
  if (data === null) {
    return (
      <Card data-testid="subscription-empty" className="uw-subscription-card">
        <Space>
          <Typography.Text>暂无订阅（一次性充值包无订阅行；体验套餐用尽或到期后可转正式）。</Typography.Text>
          <Typography.Link href="#plans">购买套餐</Typography.Link>
        </Space>
      </Card>
    );
  }

  const daysLeft = remainingDays(data.period_end);
  const totalDays = cycleDays(data.billing_cycle);
  const currentPrice = data.price;
  const currentPlans = (plans ?? []).filter((plan) => plan.audience === "personal" && plan.status === "active"
    && (plan.billing_cycle === "monthly" || plan.billing_cycle === "yearly")
    && plan.billing_cycle === data.billing_cycle);
  const renewal = currentPlans.find((plan) => plan.price === currentPrice) ?? currentPlans[0];
  const upgrade = currentPlans.find((plan) => plan.price > currentPrice);
  const due = upgrade === undefined ? null : upgradeDue(data.price, upgrade.price, daysLeft, totalDays);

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

  return (
    <Card data-testid="my-subscription" title="我的套餐" className="uw-subscription-card"
      extra={data.status === "active" && upgrade !== undefined ? (
        <PlanPurchaseFlow planId={upgrade.plan_id} configVersion={upgrade.config_version}
          label="升级" title="升级套餐（差价明细）"
          description={(
            <div data-testid="upgrade-detail">
              <Typography.Paragraph>当前套餐 ¥{data.price.toFixed(2)} → 新套餐 ¥{upgrade.price.toFixed(2)}（{billingCycleLabel(data.billing_cycle)}）</Typography.Paragraph>
              <Typography.Paragraph>差价 = (¥{upgrade.price.toFixed(2)} − ¥{data.price.toFixed(2)}) × {daysLeft}/{totalDays} 天 = <strong>¥{due}</strong></Typography.Paragraph>
              <Typography.Paragraph type="secondary">支付回调后立即生效；已入账批次不收回。</Typography.Paragraph>
            </div>
          )} />
      ) : data.status === "past_due" && renewal !== undefined ? (
        <PlanPurchaseFlow planId={renewal.plan_id} configVersion={renewal.config_version} label="恢复续订" />
      ) : data.status === "canceled" && renewal !== undefined ? (
        <PlanPurchaseFlow planId={renewal.plan_id} configVersion={renewal.config_version} label="重新购买" />
      ) : null}>
      <Descriptions column={2} size="small">
        <Descriptions.Item label="套餐">{data.name}</Descriptions.Item>
        <Descriptions.Item label="周期">{billingCycleLabel(data.billing_cycle)}</Descriptions.Item>
        <Descriptions.Item label="价格">{data.currency} {data.price.toFixed(2)}</Descriptions.Item>
        <Descriptions.Item label="快照积分">{data.credits_included}（赠送 {data.bonus_credits}）</Descriptions.Item>
        <Descriptions.Item label="积分有效期">{data.validity_days == null ? "长期有效" : `${data.validity_days} 天`}</Descriptions.Item>
        <Descriptions.Item label="到期">{formatDate(data.period_end)}</Descriptions.Item>
        <Descriptions.Item label="状态">
          <Tag color={data.status === "active" ? "success" : data.status === "past_due" ? "warning" : "default"}>{subscriptionStatusLabel(data.status)}</Tag>
        </Descriptions.Item>
        {data.status === "active" && (
          <Descriptions.Item label="自动续费">
            <Space>
              <Switch aria-label="自动续费" size="small" checked={data.auto_renew}
                onChange={(checked) => void toggleAutoRenew(checked)} />
              <Typography.Text type="secondary">关闭后权益保留至到期日，可到期重购任意档位</Typography.Text>
            </Space>
          </Descriptions.Item>
        )}
      </Descriptions>
      {(data.status === "active" || data.status === "past_due") && (
        <div className="uw-subscription-danger">
          <DangerButton size="small" confirmTitle="确认退订"
            confirmDescription="退订后权益保留至当前周期结束，到期停用；不支持退款。"
            okText="确认退订" onConfirm={cancel}>退订</DangerButton>
        </div>
      )}
    </Card>
  );
}
