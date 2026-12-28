// 主体操作（US-PLT-16）：frozen 恢复确认（二次确认＋影响说明）与正向调整表单（Q-6 口径）。

import {CONTROLS} from '@/theme/controls';
import {App, Button, Form, Input, InputNumber, Modal} from 'antd';
import {useState} from 'react';
import {request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';

export default function SubjectActions({
  ownerType,
  ownerId,
  onChanged,
}: {
  ownerType: string;
  ownerId: string;
  onChanged: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [reactivating, setReactivating] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [pending, setPending] = useState<{credits: number; reason?: string} | null>(null);

  const reactivate = async () => {
    await request(
      `/api/v1/admin/billing/subjects/${ownerType}/${encodeURIComponent(ownerId)}/reactivate`,
      {method: 'POST'},
    );
    message.success('主体已恢复 active（version+1；已停止旧轮不复活）');
    setReactivating(false);
    onChanged();
  };

  const executeAdjust = async () => {
    if (!pending) {
      return;
    }
    await request('/api/v1/admin/billing/adjustments', {
      method: 'POST',
      body: {owner_type: ownerType, owner_id: ownerId, credits: pending.credits, reason: pending.reason},
    });
    message.success(`已追加正向调整 ${pending.credits} 积分（compensation 批次＋adjust 流水）`);
    setPending(null);
    setAdjusting(false);
    onChanged();
  };

  return (
    <>
      <a onClick={() => setReactivating(true)}>恢复消费</a>
      <Button size="small" style={{marginLeft: 'var(--ant-margin-xs)'}} onClick={() => setAdjusting(true)}>
        正向调整
      </Button>
      <ConfirmChange
        open={reactivating}
        title={`恢复主体 ${ownerType}/${ownerId}`}
        diffRows={[{field: '状态', before: 'frozen', after: 'active（version+1）'}]}
        impact={[
          '恢复后该主体可发起新消费；已停止的旧轮不复活',
          '须差异核查证据齐备后由获授权运营确认（不因充值自动恢复）',
        ]}
        onConfirm={reactivate}
        onCancel={() => setReactivating(false)}
      />
      <Modal
        open={adjusting}
        title={`正向积分调整 · ${ownerType}/${ownerId}（仅正向，Q-6）`}
        footer={null}
        onCancel={() => setAdjusting(false)}>
        <Form
          layout="vertical"
          onFinish={(values: {credits: number; reason?: string}) => setPending(values)}>
          <Form.Item
            name="credits"
            label="调整积分（>0；对账确认的重复/错误扣减补偿）"
            rules={[
              {required: true},
              {validator: (_, v) => Number(v) > 0 ? Promise.resolve() : Promise.reject(new Error('仅允许正向'))},
            ]}>
            <InputNumber min={0.0001} step={1} style={{width: CONTROLS.inputMd}} precision={4} />
          </Form.Item>
          <Form.Item name="reason" label="原因说明">
            <Input placeholder="如：重复扣减补偿（工单 #123）" />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            追加调整（二次确认）
          </Button>
        </Form>
      </Modal>
      <ConfirmChange
        open={pending !== null}
        title={`正向调整 ${pending?.credits ?? 0} 积分`}
        diffRows={[
          {field: '主体', after: `${ownerType}/${ownerId}`},
          {field: '新增批次', after: 'source=compensation'},
          {field: '流水', after: "entry_type='adjust'（不改历史流水）"},
        ]}
        impact={[
          '新增 compensation 批次与 adjust 流水同事务入账',
          '不改历史流水、不启用退款/reverse（账本只追加触发器拦截）',
          '不追偿平台承担尾差',
        ]}
        onConfirm={executeAdjust}
        onCancel={() => setPending(null)}
      />
    </>
  );
}
