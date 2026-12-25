import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Modal, Radio, Space, Tag, Typography } from "antd";
import type { PublicPlanView } from "../api";
import { billingCycleLabel } from "../copy/labels";
import { usePlans, useSubscription } from "../queries/billing";
import { SettingsEmpty } from "./settings/SettingsLayout";

export interface PlanSelectionModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: (plan: PublicPlanView) => void;
  /** 下单返回配置冲突时由外层置真：提示重新确认并清空已选。 */
  conflict?: boolean;
}

const CYCLES = ["monthly", "yearly"] as const;

export function PlanSelectionModal({ open, onCancel, onConfirm, conflict = false }: PlanSelectionModalProps) {
  const { data, isLoading, isError, refetch } = usePlans();
  const subscription = useSubscription();
  const [cycle, setCycle] = useState<"monthly" | "yearly">("monthly");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [configChanged, setConfigChanged] = useState(false);

  useEffect(() => {
    if (!open) return;
    const current = subscription.data?.billing_cycle;
    setCycle(current === "yearly" ? "yearly" : "monthly");
    setSelectedId(null);
    setSelectedVersion(null);
    setConfigChanged(conflict);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, conflict]);

  const plans = useMemo(() => (data ?? []).filter(
    (plan) => plan.audience === "personal" && plan.status === "active"
      && plan.billing_cycle === cycle,
  ), [data, cycle]);

  const selectedPlan = plans.find((plan) => plan.plan_id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId === null) return;
    if (selectedPlan === null || selectedPlan.config_version !== selectedVersion) {
      setSelectedId(null);
      setSelectedVersion(null);
      setConfigChanged(true);
    }
  }, [plans, selectedId, selectedVersion, selectedPlan]);

  return (
    <Modal
      open={open}
      title="选择套餐"
      okText="确认购买"
      cancelText="取消"
      width={720}
      okButtonProps={{ disabled: selectedPlan === null }}
      onOk={() => { if (selectedPlan !== null) onConfirm(selectedPlan); }}
      onCancel={onCancel}
    >
      <div data-testid="plan-selection-modal">
        <Space orientation="vertical" size="middle" className="uw-stack">
          <Radio.Group
            aria-label="套餐周期"
            value={cycle}
            onChange={(event) => {
              setCycle(event.target.value as "monthly" | "yearly");
              setSelectedId(null);
              setSelectedVersion(null);
            }}
          >
            {CYCLES.map((value) => (
              <Radio key={value} value={value}>{billingCycleLabel(value)}</Radio>
            ))}
          </Radio.Group>
          {configChanged && (
            <Alert
              data-testid="plan-config-conflict"
              type="warning"
              showIcon
              title="套餐配置已变更"
              description="原选择已失效，请重新确认所选套餐与最新价格后购买。"
            />
          )}
          {isError ? (
            <Alert
              type="error"
              showIcon
              title="套餐读取失败"
              action={<Button onClick={() => void refetch()}>重试</Button>}
            />
          ) : isLoading ? (
            <Typography.Text role="status">套餐加载中…</Typography.Text>
          ) : plans.length === 0 ? (
            <SettingsEmpty>当前周期暂无在售套餐</SettingsEmpty>
          ) : (
            <Radio.Group
              aria-label="可选套餐"
              value={selectedId}
              onChange={(event) => {
                const id = event.target.value as string;
                const found = plans.find((plan) => plan.plan_id === id) ?? null;
                setSelectedId(id);
                setSelectedVersion(found?.config_version ?? null);
                setConfigChanged(false);
              }}
            >
              <Space orientation="vertical" className="uw-stack">
                {plans.map((plan) => (
                  <Radio key={plan.plan_id} value={plan.plan_id}
                    disabled={plan.plan_id === subscription.data?.plan_id && subscription.data?.status === "active"}
                    data-testid={`plan-option-${plan.plan_id}`}>
                    <Space size="small" wrap>
                      <Typography.Text strong>{plan.name}</Typography.Text>
                      <Typography.Text>¥{plan.price.toFixed(2)}</Typography.Text>
                      <Typography.Text>含 {plan.credits_included.toLocaleString()} 积分</Typography.Text>
                      {plan.bonus_credits > 0 && <Tag>赠送 {plan.bonus_credits}</Tag>}
                      <Typography.Text type="secondary">
                        有效期 {plan.validity_days === null ? "未配置" : `${plan.validity_days} 天`}
                      </Typography.Text>
                      {plan.plan_id === subscription.data?.plan_id && <Tag color="success">当前套餐</Tag>}
                    </Space>
                  </Radio>
                ))}
              </Space>
            </Radio.Group>
          )}
          <Typography.Paragraph type="secondary" data-testid="purchase-notice">
            购买须知：积分按批次自到账日起独立计算有效期，过期不补；积分不可兑换法定货币、不支持退款；
            支付前请确认套餐与价格；升级金额由服务端订单计算，支付回调时按现行规则复算，不承诺锁价。
          </Typography.Paragraph>
        </Space>
      </div>
    </Modal>
  );
}
