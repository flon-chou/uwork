import {Button, Card, Space, Tag, Typography, theme} from 'antd';
import type {Plan, PlanAudience} from '@/api/plan';
import StatusTag from '@/components/StatusTag';

const AUDIENCE_LABEL: Record<PlanAudience, string> = {
  personal: '个人',
  organization: '组织',
  trial: '体验',
};

const CYCLE_LABEL = {
  one_time: '一次性',
  monthly: '月付',
  yearly: '年付',
};

export default function PlanCard({
  plan,
  onEdit,
  onToggleStatus,
  editDisabled = false,
}: {
  plan: Plan;
  onEdit: () => void;
  onToggleStatus: () => void;
  editDisabled?: boolean;
}) {
  const {token} = theme.useToken();
  return (
    <Card
      title={
        <Space align="baseline" wrap>
          <Typography.Text strong>{plan.name}</Typography.Text>
          <Tag>{AUDIENCE_LABEL[plan.audience]}</Tag>
        </Space>
      }
      extra={<StatusTag status={plan.status} label={plan.status === 'active' ? '在售' : '已下架'} />}
      styles={{body: {display: 'flex', flexDirection: 'column', gap: token.margin}}}>
      <Space orientation="vertical" size={8}>
        {plan.audience !== 'trial' && (
          <Typography.Title level={4} style={{margin: 0}}>
            ¥{plan.price}
            <Typography.Text type="secondary" style={{fontSize: token.fontSize, marginLeft: token.marginXS}}>
              / {CYCLE_LABEL[plan.billing_cycle]}
            </Typography.Text>
          </Typography.Title>
        )}
        <Typography.Text>包含 {plan.credits_included.toLocaleString()} 积分</Typography.Text>
        {plan.audience !== 'trial' && plan.bonus_credits > 0 && (
          <Typography.Text type="secondary">赠送 {plan.bonus_credits.toLocaleString()} 积分</Typography.Text>
        )}
        <Typography.Text type="secondary">
          有效期：{plan.validity_days ? `${plan.validity_days} 天` : '长期有效'}
        </Typography.Text>
        {plan.audience === 'organization' && (
          <Typography.Text strong>固定席位：{plan.seat_count} 席</Typography.Text>
        )}
      </Space>
      <Space style={{marginTop: 'auto'}}>
        <Button onClick={onEdit} disabled={editDisabled}>编辑</Button>
        <Button danger={plan.status === 'active'} onClick={onToggleStatus}>
          {plan.status === 'active' ? '下架' : '上架'}
        </Button>
      </Space>
    </Card>
  );
}
