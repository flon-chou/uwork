import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal, Segmented, Space, Typography, message } from "antd";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { OrderView } from "../api";
import { isLoggedIn } from "../authStore";
import { PaymentQrModal } from "./PaymentQrModal";

export interface PlanPurchaseFlowProps {
  versionId: string;
  label: string;
  title?: string;
  description?: ReactNode;
  disabled?: boolean;
  block?: boolean;
}

export function PlanPurchaseFlow({
  versionId, label, title = "确认购买", description, disabled, block,
}: PlanPurchaseFlowProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState("wechat");
  const [order, setOrder] = useState<OrderView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paid, setPaid] = useState(false);
  const settledRef = useRef<string | null>(null);
  const poll = useQuery({
    queryKey: ["order-poll", order?.id],
    queryFn: async () => {
      const result = await window.uwork.billing.getOrder(order!.id);
      if (result.status !== 200) throw new Error("订单状态读取失败");
      return result.body as unknown as OrderView;
    },
    enabled: order !== null,
    refetchInterval: (query) => query.state.data?.status === "created" ? 2000 : false,
  });

  useEffect(() => {
    if (order === null || poll.data === undefined) return;
    if (poll.data.status === "created" || settledRef.current === order.id) return;
    settledRef.current = order.id;
    if (poll.data.status === "paid") {
      setPaid(true);
      for (const key of ["billing-balance", "me-subscription", "billing-plans", "me-ledger"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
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
      const result = await window.uwork.billing.createOrder({ plan_version_id: versionId, channel });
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
        <Space direction="vertical" style={{ width: "100%" }}>
          {description}
          {error !== null && <Alert type="error" showIcon title={error} />}
          <Space>
            <Typography.Text>支付渠道</Typography.Text>
            <Segmented aria-label="支付渠道" value={channel} onChange={(value) => setChannel(String(value))}
              options={[{ label: "微信支付", value: "wechat" }, { label: "支付宝", value: "alipay" }]} />
          </Space>
          {error !== null && <Button onClick={() => void start()}>重试</Button>}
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
