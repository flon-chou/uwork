import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Popconfirm, Space, Switch, Tag, Typography, message } from "antd";
import type { PublicPlanView } from "../api";
import { PlanPurchaseFlow } from "./PlanPurchaseFlow";
import {
  cycleDays, remainingDays, upgradeDue, type SubscriptionView,
} from "../subscription";

const CYCLE_LABELS: Record<string, string> = { monthly: "月付", yearly: "年付" };

function formatDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function MySubscriptionCard() {
  const queryClient = useQueryClient();
  const { data: plans, isLoading: plansLoading } = useQuery({
    queryKey: ["billing-plans"], staleTime: 60_000,
    queryFn: async (): Promise<PublicPlanView[]> => {
      const result = await window.uwork.billing.plans();
      if (result.status !== 200) throw new Error("套餐读取失败");
      return result.body as unknown as PublicPlanView[];
    },
  });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["me-subscription"], staleTime: 60_000,
    queryFn: async (): Promise<SubscriptionView | null> => {
      const result = await window.uwork.billing.subscription();
      if (result.status === 404) return null;
      if (result.status !== 200) throw new Error("订阅读取失败");
      return result.body as unknown as SubscriptionView;
    },
  });

  if (isLoading || plansLoading || (data === undefined && !isError)) return <Card title="我的套餐" loading style={{ marginTop: 16 }} />;
  if (isError) {
    return (
      <Card title="我的套餐" style={{ marginTop: 16 }}>
        <Alert type="error" showIcon title="订阅读取失败" />
        <Button style={{ marginTop: 8 }} onClick={() => void refetch()}>重试</Button>
      </Card>
    );
  }
  if (data === null) {
    return (
      <Card data-testid="subscription-empty" style={{ marginTop: 16 }}>
        <Space>
          <Typography.Text>暂无订阅（一次性充值包无订阅行；体验套餐用尽或到期后可转正式）。</Typography.Text>
          <Typography.Link href="#plans">购买套餐</Typography.Link>
        </Space>
      </Card>
    );
  }

  const daysLeft = remainingDays(data.period_end);
  const totalDays = cycleDays(data.billing_cycle);
  const currentPrice = Number(data.price);
  const candidates = (plans ?? [])
    .filter((plan) => plan.audience === "personal")
    .flatMap((plan) => plan.versions)
    .filter((version) => (version.billing_cycle === "monthly" || version.billing_cycle === "yearly")
      && version.billing_cycle === data.billing_cycle && Number(version.price) > currentPrice);
  const upgrade = candidates[0];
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
      await queryClient.invalidateQueries({ queryKey: ["me-subscription"] });
    } else {
      message.error("退订失败，请重试");
    }
  };

  return (
    <Card data-testid="my-subscription" title="我的套餐" style={{ marginTop: 16 }}
      extra={data.status === "active" && upgrade !== undefined ? (
        <PlanPurchaseFlow versionId={upgrade.plan_version_id} label="升级" title="升级套餐（差价明细）"
          description={(
            <div data-testid="upgrade-detail">
              <Typography.Paragraph>当前版本 ¥{data.price} → 新版本 ¥{upgrade.price}（{CYCLE_LABELS[data.billing_cycle]}）</Typography.Paragraph>
              <Typography.Paragraph>差价 = (¥{upgrade.price} − ¥{data.price}) × {daysLeft}/{totalDays} 天 = <strong>¥{due}</strong></Typography.Paragraph>
              <Typography.Paragraph type="secondary">支付回调后立即生效；已入账批次不收回。</Typography.Paragraph>
            </div>
          )} />
      ) : data.status === "past_due" ? (
        <PlanPurchaseFlow versionId={data.plan_version_id} label="恢复续订" />
      ) : data.status === "canceled" ? (
        <PlanPurchaseFlow versionId={data.plan_version_id} label="重新购买" />
      ) : null}>
      <Descriptions column={2} size="small">
        <Descriptions.Item label="周期">{CYCLE_LABELS[data.billing_cycle] ?? data.billing_cycle}</Descriptions.Item>
        <Descriptions.Item label="价格">¥{data.price}</Descriptions.Item>
        <Descriptions.Item label="到期">{formatDate(data.period_end)}</Descriptions.Item>
        <Descriptions.Item label="状态">
          <Tag color={data.status === "active" ? "success" : data.status === "past_due" ? "warning" : "default"}>{data.status}</Tag>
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
        <Popconfirm title="确认退订" description="退订后权益保留至当前周期结束，到期停用；不支持退款。"
          okText="确定" cancelText="取消" onConfirm={() => void cancel()}>
          <Button danger size="small" style={{ marginTop: 8 }}>退订</Button>
        </Popconfirm>
      )}
    </Card>
  );
}
