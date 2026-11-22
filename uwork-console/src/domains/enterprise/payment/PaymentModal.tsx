// 支付弹窗（共享单组件；P-R5「支付二维码＋订单轮询统一单组件」；US-ENT-15 开通向导与
// US-ENT-16 套餐页复用）：QRCode 呈现 code_url＋react-query 订单轮询（2s，created 才续轮，
// 关闭/收敛即停）＋onCancel 可关闭——修复 F-19「footer=null 无法关闭」「向导丢弃 code_url
// 无二维码无限轮询」。关闭提示「订单保留，可稍后在套餐页继续支付」（文案可按调用面覆写）。

import {useQuery} from '@tanstack/react-query';
import {App, Modal, QRCode, Space, Tag, Typography} from 'antd';
import {useEffect, useRef} from 'react';
import {fetchOrder, type OrderView} from '@/api/organization';

export interface PaymentOrder {
  orderId: string;
  codeUrl: string;
  amount: string;
}

const DEFAULT_CANCEL_HINT = '订单保留，可稍后在套餐页继续支付';

export default function PaymentModal({
  order,
  title,
  cancelHint = DEFAULT_CANCEL_HINT,
  onClose,
  onPaid,
  onAborted,
}: {
  order: PaymentOrder | null;
  title?: string;
  cancelHint?: string;
  onClose: () => void;
  /** 订单收敛为 paid：父组件负责成功反馈与订阅/工作台刷新 */
  onPaid: () => void;
  /** 订单收敛为未付终态（closed/payment_conflict）：父组件负责失败反馈 */
  onAborted?: (status: OrderView['status']) => void;
}) {
  const {message} = App.useApp();
  const poll = useQuery({
    queryKey: ['order-poll', order?.orderId],
    queryFn: () => fetchOrder(order!.orderId),
    enabled: !!order,
    refetchInterval: query => (query.state.data?.status === 'created' ? 2000 : false),
  });
  // 收敛防重：同一订单只回调一次（轮询回放/重渲染不重复触发）
  const settledRef = useRef<string | null>(null);
  useEffect(() => {
    if (!order) {
      return;
    }
    const status = poll.data?.status;
    if (!status || status === 'created' || settledRef.current === order.orderId) {
      return;
    }
    settledRef.current = order.orderId;
    if (status === 'paid') {
      onPaid();
    } else {
      onAborted?.(status);
    }
  }, [poll.data, order, onPaid, onAborted]);
  return (
    <Modal
      open={!!order}
      title={order ? (title ?? `支付（¥${order.amount}）`) : '支付'}
      footer={null}
      onCancel={() => {
        message.info(cancelHint);
        onClose();
      }}
    >
      <Space direction="vertical" align="center" style={{width: '100%'}}>
        {order?.codeUrl && <QRCode value={order.codeUrl} size={200} />}
        <Tag color={order ? 'processing' : 'default'}>
          {order ? '等待支付确认（订单轮询中）…' : '已停止轮询（可重新发起支付）'}
        </Tag>
        <Typography.Text type="secondary">{cancelHint}</Typography.Text>
      </Space>
    </Modal>
  );
}
