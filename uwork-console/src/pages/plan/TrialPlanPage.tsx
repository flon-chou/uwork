// 体验套餐页（US-PLT-10 界面）：配置（audience=trial 版本）＋发放中批次总量水位。

import {useQuery} from '@tanstack/react-query';
import {Alert, Card, Space, Statistic, Table, Tag} from 'antd';
import {listPlans, getTrialMetrics} from '../../api/plan';

const STATUS_TAG: Record<string, {color: string; label: string}> = {
  draft: {color: 'default', label: '草稿（未启用发放）'},
  published: {color: 'green', label: '已发布（注册自动发放中）'},
  retired: {color: 'red', label: '已退役'},
};

export default function TrialPlanPage() {
  const plans = useQuery({queryKey: ['plans', 'trial'], queryFn: () => listPlans('trial')});
  const metrics = useQuery({queryKey: ['trial-metrics'], queryFn: getTrialMetrics});
  const trialPlans = (plans.data ?? []).filter(plan => plan.audience === 'trial');

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <Card title="体验套餐 · 运营水位">
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 16}}
          title="初始值（DECISION-29）：1000 积分/30 天/全部公开模型；一切数值调整经本页套餐版本（配置驱动，不写死代码）。每账号每生命周期发放一次（邮箱唯一性兜底重复注册）。"
        />
        <Space size={32}>
          <Statistic title="发放中批次" value={metrics.data?.active_lots ?? '—'} />
          <Statistic title="累计发放积分" value={metrics.data?.granted_credits ?? '—'} />
          <Statistic title="获发账号数" value={metrics.data?.granted_accounts ?? '—'} />
        </Space>
      </Card>
      <Card title="体验套餐版本">
        <Table
          rowKey="plan_id"
          size="small"
          loading={plans.isLoading}
          dataSource={trialPlans.flatMap(plan =>
            plan.versions.map(version => ({...version, code: plan.code})),
          )}
          pagination={false}
          columns={[
            {title: '套餐', dataIndex: 'code', key: 'code'},
            {title: '版本', dataIndex: 'version', key: 'version'},
            {
              title: '状态',
              dataIndex: 'status',
              key: 'status',
              render: (value: string) => (
                <Tag color={STATUS_TAG[value]?.color}>{STATUS_TAG[value]?.label ?? value}</Tag>
              ),
            },
            {title: '体验积分', dataIndex: 'credits_included', key: 'credits'},
            {title: '有效期(天)', dataIndex: 'validity_days', key: 'validity'},
            {
              title: '模型集',
              key: 'models',
              render: (_, v) => {
                const allowed = v.limits.filter(l => l.limit_key.startsWith('allowed_model:'));
                return allowed.length === 0 ? '全部公开模型' : `${allowed.length} 个模型（已收窄）`;
              },
            },
          ]}
        />
      </Card>
    </Space>
  );
}

