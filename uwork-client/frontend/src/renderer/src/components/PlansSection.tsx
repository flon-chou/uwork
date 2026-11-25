import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Col, Row, Tag, Typography } from "antd";
import type { PublicPlanView } from "../api";
import { isLoggedIn } from "../authStore";
import { PlanPurchaseFlow } from "./PlanPurchaseFlow";

const CYCLE_LABELS: Record<string, string> = { monthly: "月付", yearly: "年付" };

export function PurchaseNotice() {
  return (
    <Alert data-testid="purchase-notice" type="info" showIcon title="购买须知"
      description="积分按批次自到账日起独立计算有效期，过期不补；积分不可兑换法定货币、不支持退款；支付前请确认套餐与价格。" />
  );
}

function PlanCard({ plan }: { plan: PublicPlanView }) {
  return (
    <Card data-testid={`plan-card-${plan.plan_id}`}
      title={`${plan.name} · ${CYCLE_LABELS[plan.billing_cycle] ?? plan.billing_cycle}`}>
      <Typography.Paragraph><strong style={{ fontSize: 24 }}>¥{plan.price.toFixed(2)}</strong></Typography.Paragraph>
      <Typography.Paragraph>
        含 <strong>{plan.credits_included.toLocaleString()}</strong> 积分
        {plan.bonus_credits > 0 && <Tag color="gold" style={{ marginLeft: 8 }}>赠送 {plan.bonus_credits}</Tag>}
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        积分有效期 {plan.validity_days === null ? "未配置" : `${plan.validity_days} 天`}
      </Typography.Paragraph>
      <PlanPurchaseFlow planId={plan.plan_id} configVersion={plan.config_version} block
        label={isLoggedIn() ? "购买" : "登录后购买"} />
    </Card>
  );
}

export function PlansSection() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["billing-plans"],
    staleTime: 60_000,
    queryFn: async (): Promise<PublicPlanView[]> => {
      const result = await window.uwork.billing.plans();
      if (result.status !== 200) throw new Error("套餐读取失败");
      return result.body as unknown as PublicPlanView[];
    },
  });
  const plans = (data ?? []).filter((plan) => plan.audience === "personal" && plan.status === "active"
    && (plan.billing_cycle === "monthly" || plan.billing_cycle === "yearly"));

  return (
    <div data-testid="plans-section" style={{ marginTop: 16 }}>
      <PurchaseNotice />
      {isError ? (
        <Alert type="error" showIcon title="套餐读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />
      ) : (
        <Row gutter={12} style={{ marginTop: 12 }}>
          {isLoading && <Col>加载中…</Col>}
          {plans.map((plan) => (
            <Col key={plan.plan_id} span={8}>
              <PlanCard plan={plan} />
            </Col>
          ))}
        </Row>
      )}
    </div>
  );
}
