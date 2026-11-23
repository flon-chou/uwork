/**
 * 「我的套餐」卡（T-d02 前端半边；US-CLI-73）：版本/周期/auto_renew 开关/到期；
 * 升级入口带差价明细（P-6 折算＋立即生效说明）＋M-3 支付闭环（复用 PlansSection
 * 同一 PaymentQrModal：下单成功弹二维码轮询，与套餐购买一致）；退订二次确认
 * （权益保留至 period_end，无退款路径）；一次性充值包无订阅行（空态引导购买）。
 * 无降级入口（§5.3 裁定：引导＝关闭自动续费 → 到期重购，界面不提供降级操作）。
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Descriptions, Modal, Popconfirm, Space, Switch, Tag, Typography, message } from "antd";
import { useState } from "react";
import type { OrderView, PublicPlanView } from "../api";
import { PaymentQrModal } from "./PaymentQrModal";
import {
  cycleDays,
  remainingDays,
  upgradeDue,
  type SubscriptionView,
} from "../subscription";

/** 公开套餐查询（与 PlansSection 同 key 共享缓存）。 */
function usePlans() {
  return useQuery({
    queryKey: ["billing-plans"],
    staleTime: 60_000,
    queryFn: async (): Promise<PublicPlanView[]> => {
      const result = await window.uwork.billing.plans();
      return result.status === 200 ? (result.body as unknown as PublicPlanView[]) : [];
    },
  });
}

const CYCLE_LABELS: Record<string, string> = { monthly: "按月", yearly: "按年", one_time: "一次性" };

function formatDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function MySubscriptionCard() {
  const queryClient = useQueryClient();
  const { data: plans } = usePlans();
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeTarget, setUpgradeTarget] = useState<string | null>(null);
  const [cancelNote, setCancelNote] = useState<string | null>(null);
  // M-3：升级订单（下单成功弹二维码轮询——与 PlansSection 同一支付链）
  const [upgradeOrder, setUpgradeOrder] = useState<OrderView | null>(null);
  const [upgrading, setUpgrading] = useState(false);
  const { data, refetch } = useQuery({
    queryKey: ["me-subscription"],
    staleTime: 60_000,
    queryFn: async (): Promise<SubscriptionView | null> => {
      const result = await window.uwork.billing.subscription();
      return result.status === 200 ? (result.body as unknown as SubscriptionView) : null;
    },
  });

  if (data === undefined) return null;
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
  // 升级候选＝同套餐内价格更高的在售版本（无降级候选——不提供降级入口）
  const candidates = (plans ?? [])
    .flatMap((plan) => plan.versions)
    .filter((v) => Number(v.price) > currentPrice && v.billing_cycle === data.billing_cycle);

  const toggleAutoRenew = async (enabled: boolean) => {
    await window.uwork.billing.setAutoRenew(enabled);
    await refetch();
  };

  const cancel = async () => {
    const result = await window.uwork.billing.cancelSubscription();
    if (result.status === 200) {
      const note = result.body.note;
      setCancelNote(typeof note === "string" ? note : "权益保留至当前周期结束，到期后停用");
      await refetch();
      void queryClient.invalidateQueries({ queryKey: ["me-subscription"] });
    }
  };

  return (
    <Card
      data-testid="my-subscription"
      title="我的套餐"
      style={{ marginTop: 16 }}
      extra={
        candidates.length > 0 && (
          <Button
            size="small"
            onClick={() => {
              setUpgradeTarget(candidates[0]?.plan_version_id ?? null);
              setUpgradeOpen(true);
            }}
          >
            升级
          </Button>
        )
      }
    >
      <Descriptions column={2} size="small">
        <Descriptions.Item label="周期">{CYCLE_LABELS[data.billing_cycle] ?? data.billing_cycle}</Descriptions.Item>
        <Descriptions.Item label="价格">¥{data.price}</Descriptions.Item>
        <Descriptions.Item label="到期">{formatDate(data.period_end)}</Descriptions.Item>
        <Descriptions.Item label="状态">
          <Tag color={data.status === "active" ? "success" : data.status === "past_due" ? "warning" : "default"}>
            {data.status}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="自动续费">
          <Space>
            <Switch
              aria-label="自动续费"
              size="small"
              checked={data.auto_renew}
              onChange={(checked) => void toggleAutoRenew(checked)}
            />
            <Typography.Text type="secondary">关闭后权益保留至到期日，可到期重购任意档位</Typography.Text>
          </Space>
        </Descriptions.Item>
      </Descriptions>
      {cancelNote !== null && (
        <Typography.Paragraph type="warning" style={{ marginTop: 8 }}>
          {cancelNote}
        </Typography.Paragraph>
      )}
      <Popconfirm
        title="确认退订"
        description="退订后权益保留至当前周期结束，到期停用；不支持退款。"
        okText="确定"
        cancelText="取消"
        onConfirm={() => void cancel()}
      >
        <Button danger size="small" style={{ marginTop: 8 }}>
          退订
        </Button>
      </Popconfirm>
      <Modal
        open={upgradeOpen}
        title="升级套餐（差价明细）"
        okText="支付差价升级"
        cancelText="取消"
        confirmLoading={upgrading}
        onOk={() => {
          if (upgradeTarget === null) {
            setUpgradeOpen(false);
            return;
          }
          // M-3：下单成功弹二维码轮询（code_url 不再丢弃）；失败如实提示可重试
          setUpgrading(true);
          void window.uwork.billing
            .createOrder({ plan_version_id: upgradeTarget, channel: "wechat" })
            .then((result) => {
              if (result.status === 200 || result.status === 201) {
                setUpgradeOpen(false);
                setUpgradeOrder(result.body as unknown as OrderView);
              } else {
                message.error("下单失败，请稍后重试（未产生扣款）");
              }
            })
            .finally(() => setUpgrading(false));
        }}
        onCancel={() => setUpgradeOpen(false)}
      >
        {(() => {
          const target = candidates.find((c) => c.plan_version_id === upgradeTarget);
          if (target === undefined) return null;
          const due = upgradeDue(data.price, target.price, daysLeft, totalDays);
          return (
            <div data-testid="upgrade-detail">
              <Typography.Paragraph>
                当前版本 ¥{data.price} → 新版本 ¥{target.price}（{CYCLE_LABELS[data.billing_cycle] ?? data.billing_cycle}）
              </Typography.Paragraph>
              <Typography.Paragraph>
                差价 = (¥{target.price} − ¥{data.price}) × {daysLeft}/{totalDays} 天 ={" "}
                <strong>¥{due}</strong>
              </Typography.Paragraph>
              <Typography.Paragraph type="secondary">
                支付回调后立即生效：新版本积分即时入账、限额即时切换（预检权益下一轮生效）；已入账批次不收回。
              </Typography.Paragraph>
            </div>
          );
        })()}
      </Modal>
      {/* M-3：升级支付闭环（二维码＋订单轮询；与套餐购买同一 PaymentQrModal） */}
      <PaymentQrModal order={upgradeOrder} onClose={() => setUpgradeOrder(null)} />
    </Card>
  );
}
