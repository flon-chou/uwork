// 体验套餐页（US-PLT-10 界面；§5.5 只读看板形态）：MetricCard 水位（发放中批次/累计积分/获发账号）
// ＋配置版本表（StatusTag 归一）。

import {useQuery} from '@tanstack/react-query';
import {Alert, Card, Space} from 'antd';
import {listPlans, getTrialMetrics} from '@/api/plan';
import DataTable from '@/components/DataTable';
import MetricCard from '@/components/MetricCard';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';

export default function TrialPlanPage() {
  const plans = useQuery({queryKey: ['plans', 'trial'], queryFn: () => listPlans('trial')});
  const metrics = useQuery({queryKey: ['trial-metrics'], queryFn: getTrialMetrics});
  const trialPlans = (plans.data ?? []).filter(plan => plan.audience === 'trial');

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <PageHeader
        title="体验套餐"
        description="新注册按已发布体验配置自动发放一次（每账号每生命周期；邮箱唯一性兜底重复注册）"
      />
      <Alert
        type="info"
        showIcon
        title="初始值（DECISION-29）：1000 积分/30 天/全部公开模型；一切数值调整经套餐版本（配置驱动，不写死代码）。每账号每生命周期发放一次（邮箱唯一性兜底重复注册）。"
      />
      <Space size={16} wrap>
        <MetricCard label="发放中批次" value={metrics.isLoading ? '—' : (metrics.data?.active_lots ?? '—')} loading={metrics.isLoading} />
        <MetricCard label="累计发放积分" value={metrics.isLoading ? '—' : (metrics.data?.granted_credits ?? '—')} loading={metrics.isLoading} />
        <MetricCard label="获发账号数" value={metrics.isLoading ? '—' : (metrics.data?.granted_accounts ?? '—')} loading={metrics.isLoading} />
      </Space>
      <Card title="体验套餐版本">
        <DataTable
          size="compact"
          rowKey="plan_id"
          loading={plans.isLoading}
          dataSource={trialPlans.flatMap(plan =>
            plan.versions.map(version => ({...version, code: plan.code})),
          )}
          columns={[
            {title: '套餐', dataIndex: 'code', key: 'code', ellipsis: true},
            {title: '版本', dataIndex: 'version', key: 'version'},
            {
              title: '状态',
              dataIndex: 'status',
              key: 'status',
              render: (value: string) => <StatusTag status={value} />,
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
