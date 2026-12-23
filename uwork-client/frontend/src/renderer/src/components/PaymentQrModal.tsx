import { Button, Modal, QRCode, Space, Tag, Typography } from "antd";
import type { OrderView } from "../api";

const KEPT_HINT = "订单保留，可稍后在购买记录中继续支付";

export function PaymentQrModal({
  order,
  paid = false,
  status,
  error,
  onClose,
}: {
  order: OrderView | null;
  paid?: boolean;
  status?: string;
  error?: boolean;
  onClose: () => void;
}) {
  const close = () => {
    onClose();
  };
  return (
    <Modal open={order !== null} title={order ? `支付（¥${order.amount}）` : "支付"}
      footer={<Button data-testid="payment-close" onClick={close}>关闭</Button>}
      onCancel={close}>
      <div data-testid="payment-modal">
        <Space orientation="vertical" align="center" className="uw-stack uw-stack-center">
          {order?.code_url && <QRCode value={order.code_url} size={200} />}
          {error ? (
            <Tag color="error">订单状态读取失败，请重试</Tag>
          ) : paid ? (
            <Tag color="success" data-testid="payment-paid">支付成功</Tag>
          ) : status === "payment_conflict" ? (
            <Tag color="error">支付金额冲突，已转人工处理</Tag>
          ) : status === "closed" ? (
            <Tag>订单未支付已关闭，可重新发起</Tag>
          ) : (
            <Tag color="processing">等待支付确认…</Tag>
          )}
          <Typography.Text type="secondary" data-testid="payment-kept">{KEPT_HINT}</Typography.Text>
        </Space>
      </div>
    </Modal>
  );
}
