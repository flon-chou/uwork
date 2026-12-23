import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Space, Switch, Tag, Typography, message } from "antd";
import { billingCycleLabel, subscriptionStatusLabel } from "../copy/labels";
import { formatDate } from "../format/datetime";
import { useSubscription } from "../queries/billing";
import { useAuthStore } from "../authStore";
import { accountKey } from "../queries/keys";
import { DangerButton } from "./ui/DangerButton";

export function MySubscriptionCard({ onChoosePlan, onShowOrders }: { onChoosePlan?: () => void; onShowOrders?: () => void }) {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const { data, isLoading, isError, refetch } = useSubscription();

  if (isLoading || (data === undefined && !isError)) {
    return <Card title="我的套餐" loading className="uw-subscription-card" />;
  }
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
          <Typography.Text>暂无订阅（体验套餐用尽或到期后可转正式）。</Typography.Text>
          <Button onClick={onShowOrders}>购买记录</Button>
          <Button onClick={onChoosePlan}>购买套餐</Button>
        </Space>
      </Card>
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
    ? "升级或续费套餐"
    : data.status === "past_due"
      ? "恢复续订"
      : "重新购买";

  return (
    <Card data-testid="my-subscription" title="我的套餐" className="uw-subscription-card"
      extra={<Space><Button onClick={onShowOrders}>购买记录</Button><Button type="primary" onClick={onChoosePlan}>{actionLabel}</Button></Space>}>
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
