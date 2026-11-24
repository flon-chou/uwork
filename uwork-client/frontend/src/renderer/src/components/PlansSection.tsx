import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Col, Row, Tag, Typography } from "antd";
import type { PublicPlanVersionView } from "../api";
import { isLoggedIn } from "../authStore";
import { PlanPurchaseFlow } from "./PlanPurchaseFlow";

const CYCLE_LABELS: Record<string, string> = { monthly: "月付", yearly: "年付" };

export function PurchaseNotice() {
  return (
    <Alert data-testid="purchase-notice" type="info" showIcon title="购买须知"
      description="积分按批次自到账日起独立计算有效期，过期不补；积分不可兑换法定货币、不支持退款；支付前请确认套餐版本与价格。" />
  );
}

function PlanCard({ planCode, version }: { planCode: string; version: PublicPlanVersionView }) {
  return (
    <Card data-testid={`plan-card-${version.plan_version_id}`}
      title={`${planCode} · ${CYCLE_LABELS[version.billing_cycle] ?? version.billing_cycle}`}>
      <Typography.Paragraph><strong style={{ fontSize: 24 }}>¥{version.price}</strong></Typography.Paragraph>
      <Typography.Paragraph>
        含 <strong>{version.credits_included.toLocaleString()}</strong> 积分
        {(version.bonus_credits ?? 0) > 0 && <Tag color="gold" style={{ marginLeft: 8 }}>赠送 {version.bonus_credits}</Tag>}
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">积分有效期 {version.validity_days} 天</Typography.Paragraph>
      <PlanPurchaseFlow versionId={version.plan_version_id} block
        label={isLoggedIn() ? "购买" : "登录后购买"} />
    </Card>
  );
}

export function PlansSection() {
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["billing-plans"],
    staleTime: 60_000,
    queryFn: async () => {
      const result = await window.uwork.billing.plans();
      if (result.status !== 200) throw new Error("套餐读取失败");
      return result.body as unknown as Record<string, unknown>[];
    },
  });
  const versions = (data ?? [])
    .filter((plan) => plan.audience === "personal")
    .flatMap((plan) => ((plan.versions as PublicPlanVersionView[] | undefined) ?? [])
      .filter((version) => version.billing_cycle === "monthly" || version.billing_cycle === "yearly")
      .map((version) => ({ planCode: String(plan.code), version })));

  return (
    <div data-testid="plans-section" style={{ marginTop: 16 }}>
      <PurchaseNotice />
      {isError ? (
        <Alert type="error" showIcon title="套餐读取失败" action={<Button onClick={() => void refetch()}>重试</Button>} />
      ) : (
        <Row gutter={12} style={{ marginTop: 12 }}>
          {isLoading && <Col>加载中…</Col>}
          {versions.map(({ planCode, version }) => (
            <Col key={version.plan_version_id} span={8}>
              <PlanCard planCode={planCode} version={version} />
            </Col>
          ))}
        </Row>
      )}
    </div>
  );
}
