import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Tag, Typography } from "antd";
import type { PublicPlanView } from "../api";
import { isLoggedIn } from "../authStore";
import { usePlans, useSubscription } from "../queries/billing";
import { PlanPurchaseFlow } from "./PlanPurchaseFlow";
import { CardGrid } from "./ui/CardGrid";
import { billingCycleLabel } from "../copy/labels";

export function PurchaseNotice() {
  return (
    <Alert data-testid="purchase-notice" type="info" showIcon title="购买须知"
      description="积分按批次自到账日起独立计算有效期，过期不补；积分不可兑换法定货币、不支持退款；支付前请确认套餐与价格。" />
  );
}

function PlanCard({ plan, current }: { plan: PublicPlanView; current: boolean }) {
  return (
    <Card data-testid={`plan-card-${plan.plan_id}`}
      title={`${plan.name} · ${billingCycleLabel(plan.billing_cycle)}`}>
      <Typography.Paragraph><strong className="uw-plan-price">¥{plan.price.toFixed(2)}</strong></Typography.Paragraph>
      <Typography.Paragraph>
        含 <strong>{plan.credits_included.toLocaleString()}</strong> 积分
        {plan.bonus_credits > 0 && <Tag className="uw-tag-gold uw-plan-bonus">赠送 {plan.bonus_credits}</Tag>}
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        积分有效期 {plan.validity_days === null ? "未配置" : `${plan.validity_days} 天`}
      </Typography.Paragraph>
      {current ? <Tag color="success">当前套餐</Tag> : <PlanPurchaseFlow planId={plan.plan_id} configVersion={plan.config_version} block
        label={isLoggedIn() ? "购买" : "登录后购买"} />}
    </Card>
  );
}

export function PlansSection() {
  const { data, isLoading, isError, refetch } = usePlans();
  const subscription = useSubscription();
  const currentPlanId = subscription.data?.plan_id;
  const plans = (data ?? []).filter((plan) => plan.audience === "personal" && plan.status === "active"
    && (plan.billing_cycle === "monthly" || plan.billing_cycle === "yearly"));

  return (
    <div data-testid="plans-section" className="uw-plans-section">
      <PurchaseNotice />
      {isError ? (
        <Alert type="error" showIcon title="套餐读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />
      ) : isLoading ? (
        <Typography.Text>加载中…</Typography.Text>
      ) : plans.length === 0 ? (
        <Empty description="暂无在售套餐" />
      ) : (
        <CardGrid minItemWidth={240}>{plans.map((plan) => <PlanCard key={plan.plan_id} plan={plan} current={plan.plan_id === currentPlanId} />)}</CardGrid>
      )}
    </div>
  );
}
