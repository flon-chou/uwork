/**
 * 套餐卡与下单（T-d01；US-CLI-42）：公开套餐卡（游客可浏览）＋购前告知（积分不可兑换
 * 法币、过期不补）＋双渠道（微信/支付宝）下单 → 支付二维码弹窗（PaymentQrModal）。
 * 未登录：可浏览、购买引导登录（服务端拒绝未登录下单——前端只做引导）。
 */

import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Col, Row, Segmented, Space, Tag, Typography } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import type { OrderView, PublicPlanView, PublicPlanVersionView } from "../api";
import { isLoggedIn } from "../authStore";
import { PaymentQrModal } from "./PaymentQrModal";

const CYCLE_LABELS: Record<string, string> = {
  monthly: "按月",
  yearly: "按年",
  one_time: "一次性",
};

/** 购前告知（US-CLI-42 判据：积分不可兑换法币、过期不补——§5.2.1/§5.9）。 */
export function PurchaseNotice() {
  return (
    <Alert
      data-testid="purchase-notice"
      type="info"
      showIcon
      message="购买须知"
      description="积分按批次自到账日起独立计算有效期（充值 12 个月【示例】），过期不补；积分不可兑换法定货币、不支持退款；支付前请确认套餐版本与价格。"
    />
  );
}

function PlanCard({
  version,
  onBuy,
  buyLabel,
}: {
  version: PublicPlanVersionView;
  onBuy: (version: PublicPlanVersionView) => void;
  buyLabel: string;
}) {
  return (
    <Card data-testid={`plan-card-${version.plan_version_id}`} title={CYCLE_LABELS[version.billing_cycle] ?? version.billing_cycle}>
      <Typography.Paragraph>
        <strong style={{ fontSize: 24 }}>¥{version.price}</strong>
      </Typography.Paragraph>
      <Typography.Paragraph>
        含 <strong>{version.credits_included.toLocaleString()}</strong> 积分
        {(version.bonus_credits ?? 0) > 0 && (
          <Tag color="gold" style={{ marginLeft: 8 }}>
            赠送 {version.bonus_credits}
          </Tag>
        )}
      </Typography.Paragraph>
      <Typography.Paragraph type="secondary">
        积分有效期 {version.validity_days} 天
      </Typography.Paragraph>
      <Button type="primary" block onClick={() => onBuy(version)}>
        {buyLabel}
      </Button>
    </Card>
  );
}

export function PlansSection() {
  const navigate = useNavigate();
  const [channel, setChannel] = useState<string>("wechat");
  const [order, setOrder] = useState<OrderView | null>(null);
  const { data, isLoading } = useQuery({
    queryKey: ["billing-plans"],
    staleTime: 60_000,
    queryFn: async () => {
      const result = await window.uwork.billing.plans();
      return result.status === 200 ? (result.body as unknown as PublicPlanView[] | null) : null;
    },
  });
  const versions = (data ?? []).flatMap((plan) => plan.versions);

  const buy = async (version: PublicPlanVersionView) => {
    if (!isLoggedIn()) {
      navigate("/login");
      return;
    }
    const result = await window.uwork.billing.createOrder({
      plan_version_id: version.plan_version_id,
      channel,
    });
    if (result.status === 200 || result.status === 201) {
      setOrder(result.body as unknown as OrderView);
    }
  };

  return (
    <div data-testid="plans-section" style={{ marginTop: 16 }}>
      <PurchaseNotice />
      <div style={{ margin: "12px 0" }}>
        <Space>
          <Typography.Text>支付渠道：</Typography.Text>
          <Segmented
            aria-label="支付渠道"
            options={[
              { label: "微信支付", value: "wechat" },
              { label: "支付宝", value: "alipay" },
            ]}
            value={channel}
            onChange={(v) => setChannel(v as string)}
          />
        </Space>
      </div>
      <Row gutter={12}>
        {isLoading && <Col>加载中…</Col>}
        {versions.map((version) => (
          <Col key={version.plan_version_id} span={8}>
            <PlanCard
              version={version}
              onBuy={(v) => void buy(v)}
              buyLabel={isLoggedIn() ? "购买" : "登录后购买"}
            />
          </Col>
        ))}
      </Row>
      <PaymentQrModal order={order} onClose={() => setOrder(null)} />
    </div>
  );
}
