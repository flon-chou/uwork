/**
 * 支付二维码弹窗（T-d01；形制沿阶段 4 console PaymentModal——QRCode 呈现 code_url＋
 * react-query 订单轮询 2s（created 才续轮，收敛即停）＋关闭提示订单保留）。
 * 客户端独立实现（不引用 console 资产，GUARDRAIL-14）。
 */

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, message as antdMessage, Modal, QRCode, Space, Tag, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import type { OrderView } from "../api";

const KEPT_HINT = "订单保留，可稍后在套餐页继续支付";

export function PaymentQrModal({
  order,
  onClose,
}: {
  order: OrderView | null;
  onClose: () => void;
}) {
  const message = antdMessage;
  const queryClient = useQueryClient();
  const [paid, setPaid] = useState(false);
  const poll = useQuery({
    queryKey: ["order-poll", order?.id],
    queryFn: async () => {
      const result = await window.uwork.billing.getOrder(order!.id);
      return result.status === 200 ? (result.body as unknown as OrderView) : null;
    },
    enabled: order !== null,
    refetchInterval: (query) => (query.state.data?.status === "created" ? 2000 : false),
  });
  // 收敛防重：同一订单只处理一次
  const settledRef = useRef<string | null>(null);
  useEffect(() => {
    if (order === null) return;
    const status = poll.data?.status;
    if (!status || status === "created" || settledRef.current === order.id) return;
    settledRef.current = order.id;
    if (status === "paid") {
      setPaid(true);
      message.success("支付成功，积分已入账");
      void queryClient.invalidateQueries({ queryKey: ["billing-balance"] });
    } else if (status === "payment_conflict") {
      message.error("支付金额冲突，已转人工处理（不重复扣款）");
    } else {
      message.info("订单未支付已关闭，可重新发起");
    }
  }, [poll.data, order, message, queryClient]);

  return (
    <Modal
      open={order !== null}
      title={order ? `支付（¥${order.amount}）` : "支付"}
      footer={
        <Button data-testid="payment-close" onClick={() => {
          if (!paid) message.info(KEPT_HINT);
          onClose();
        }}>
          关闭
        </Button>
      }
      onCancel={() => {
        if (!paid) message.info(KEPT_HINT);
        onClose();
      }}
    >
      <div data-testid="payment-modal">
      <Space direction="vertical" align="center" style={{ width: "100%" }}>
        {order?.code_url && <QRCode value={order.code_url} size={200} />}
        {paid ? (
          <Tag color="success" data-testid="payment-paid">
            支付成功
          </Tag>
        ) : (
          <Tag color="processing">等待支付确认（订单轮询中）…</Tag>
        )}
        <Typography.Text type="secondary" data-testid="payment-kept">
          {KEPT_HINT}
        </Typography.Text>
      </Space>
      </div>
    </Modal>
  );
}
