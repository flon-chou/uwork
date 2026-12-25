import { useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Modal, Space } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OrderView } from "../api";
import { authStore, useAuthStore } from "../authStore";
import { useOrderPoll } from "../queries/billing";
import { accountKey, publicKey } from "../queries/keys";
import { PaymentQrModal } from "./PaymentQrModal";

export interface PlanPurchaseFlowProps {
  planId: string;
  configVersion: number;
  label: string;
  title?: string;
  description?: ReactNode;
  disabled?: boolean;
  block?: boolean;
  /** 由套餐选择弹窗直接发起：跳过二次确认弹窗，下单成功直接展示二维码。 */
  autoStart?: boolean;
  onAutoClose?: () => void;
  onConfigConflict?: () => void;
}

export function PlanPurchaseFlow({
  planId, configVersion, label, title = "确认购买", description, disabled, block,
  autoStart = false, onAutoClose, onConfigConflict,
}: PlanPurchaseFlowProps) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const currentAccountId = useAuthStore((session) => session?.accountId ?? null);
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [orderAccountId, setOrderAccountId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState(false);
  const settledRef = useRef<string | null>(null);
  const autoKeyRef = useRef<string | null>(null);
  // 切账号后旧订单不再轮询，也不拿旧账号的回执更新新账号
  const pollOrder = orderAccountId === currentAccountId ? order : null;
  const poll = useOrderPoll(pollOrder);

  useEffect(() => {
    if (order === null || orderAccountId === null) return;
    if (currentAccountId !== orderAccountId) return;
    const status = poll.data?.status ?? order.status;
    if (status === "created" || settledRef.current === order.id) return;
    settledRef.current = order.id;
    if (status === "paid") {
      setPaid(true);
      for (const key of [
        accountKey(orderAccountId, "balance"),
        accountKey(orderAccountId, "subscription"),
        accountKey(orderAccountId, "ledger"),
        accountKey(orderAccountId, "rounds"),
        accountKey(orderAccountId, "orders"),
        publicKey("plans"),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [poll.data, order, orderAccountId, currentAccountId, queryClient]);

  const start = async () => {
    if (planId === "") return;
    setSubmitting(true);
    try {
      const result = await window.uwork.billing.createOrder({ plan_id: planId, config_version: configVersion });
      if (result.status === 409 && result.body.code === "PLAN_CONFIG_CHANGED") {
        await queryClient.invalidateQueries({ queryKey: publicKey("plans") });
        setError("套餐配置已变更，请刷新后重试");
        onConfigConflict?.();
        return;
      }
      if (result.status !== 200 && result.status !== 201) {
        setError("下单失败，请重试");
        return;
      }
      setError(null);
      setOrder(result.body as unknown as OrderView);
      setOrderAccountId(authStore.get()?.accountId ?? null);
      setPaid(false);
      settledRef.current = null;
      setOpen(false);
    } catch {
      setError("下单失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (planId === "") {
      autoKeyRef.current = null;
      return;
    }
    if (!autoStart) return;
    const key = `${planId}:${configVersion}`;
    if (autoKeyRef.current === key) return;
    autoKeyRef.current = key;
    void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, planId, configVersion]);

  if (autoStart && planId === "") return null;

  return (
    <>
      {!autoStart && (
        <Button type="primary" block={block} disabled={disabled} loading={submitting}
          onClick={() => setOpen(true)}>{label}</Button>
      )}
      {!autoStart && (
        <Modal open={open} title={title} confirmLoading={submitting}
          okText="确认下单" cancelText="取消"
          onOk={() => void start()} onCancel={() => setOpen(false)}>
          <Space orientation="vertical" className="uw-stack">
            {description}
            {error !== null && <Alert type="error" showIcon title={error} />}
            {error === "下单失败，请重试" && <Button onClick={() => void start()}>重试</Button>}
          </Space>
        </Modal>
      )}
      {/* autoStart 跳过确认弹窗后无可见错误面：非冲突失败以可重试弹窗承接；409 冲突交回选择弹窗提示 */}
      {autoStart && error === "下单失败，请重试" && (
        <Modal open title="下单失败" okText="重试" cancelText="取消"
          confirmLoading={submitting}
          onOk={() => void start()}
          onCancel={() => { setError(null); onAutoClose?.(); }}>
          {error}
        </Modal>
      )}
      <PaymentQrModal order={order} paid={paid} status={poll.data?.status}
        error={poll.isError && pollOrder !== null} onClose={() => {
          if (!paid) message.info("订单保留，可稍后在购买记录中继续支付");
          setOrder(null);
          setOrderAccountId(null);
          setPaid(false);
          onAutoClose?.();
        }} />
    </>
  );
}
