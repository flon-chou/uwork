import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal, Space, message } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { OrderView } from "../api";
import { authStore, isLoggedIn } from "../authStore";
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
}

export function PlanPurchaseFlow({
  planId, configVersion, label, title = "确认购买", description, disabled, block,
}: PlanPurchaseFlowProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<OrderView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState(false);
  const settledRef = useRef<string | null>(null);
  const poll = useOrderPoll(order);

  useEffect(() => {
    if (order === null) return;
    const status = poll.data?.status ?? order.status;
    if (status === "created" || settledRef.current === order.id) return;
    settledRef.current = order.id;
    if (status === "paid") {
      setPaid(true);
      const accountId = authStore.get()?.accountId ?? null;
      for (const key of [
        accountKey(accountId, "balance"),
        accountKey(accountId, "subscription"),
        accountKey(accountId, "ledger"),
        publicKey("plans"),
      ]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    }
  }, [poll.data, order, queryClient]);

  const start = async () => {
    if (!isLoggedIn()) {
      navigate("/login");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const result = await window.uwork.billing.createOrder({ plan_id: planId, config_version: configVersion });
      if (result.status === 409 && result.body.code === "PLAN_CONFIG_CHANGED") {
        await queryClient.invalidateQueries({ queryKey: publicKey("plans") });
        setError("套餐配置已变更，请刷新后重试");
        return;
      }
      if (result.status !== 200 && result.status !== 201) {
        setError("下单失败，请重试");
        return;
      }
      setOrder(result.body as unknown as OrderView);
      setPaid(false);
      settledRef.current = null;
      setOpen(false);
    } catch {
      setError("下单失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Button type="primary" block={block} disabled={disabled} loading={submitting}
        onClick={() => setOpen(true)}>{label}</Button>
      <Modal open={open} title={title} confirmLoading={submitting}
        okText="确认下单" cancelText="取消"
        onOk={() => void start()} onCancel={() => setOpen(false)}>
        <Space orientation="vertical" className="uw-stack">
          {description}
          {error !== null && <Alert type="error" showIcon title={error} />}
          {error === "下单失败，请重试" && <Button onClick={() => void start()}>重试</Button>}
        </Space>
      </Modal>
      <PaymentQrModal order={order} paid={paid} status={poll.data?.status}
        error={poll.isError} onClose={() => {
          if (!paid) message.info("订单保留，可稍后在套餐页继续支付");
          setOrder(null);
        }} />
    </>
  );
}
