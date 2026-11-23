// 运营概览页（console-ui.md §7.1；UI-5）：域首页——只读源指标卡网格 + 待办 + 快捷入口。
// 数据约束：只调列表/只读 GET（catalog/experts/channels/plans/pricing/pricing-config/
// reconcile daily·hourly·unpaired）；禁专家/制品 detail（人设/bindings 正文）与 POST 探活（副作用）；
// 指标元数据级，不含会话正文/提示词/文件正文（REQ-QUALITY-04）。

import {useQuery} from '@tanstack/react-query';
import {Alert, Card, Flex, List, Typography, theme} from 'antd';
import {useNavigate} from 'react-router';
import DataTable from '@/components/DataTable';
import MetricCard from '@/components/MetricCard';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {listCapabilities} from '@/api/catalog';
import {listExperts} from '@/api/expert';
import {listChannels} from '@/api/model';
import {listPlans} from '@/api/plan';
import {getPricing, getPricingConfig} from '@/api/model';
import {getReconcileDaily, getReconcileHourly, getReconcileUnpaired} from '@/api/reconcile';

export default function OverviewPage() {
  const navigate = useNavigate();
  const {token} = theme.useToken();

  const capabilities = useQuery({queryKey: ['capabilities', '', ''], queryFn: () => listCapabilities()});
  const experts = useQuery({queryKey: ['experts'], queryFn: () => listExperts()});
  const channels = useQuery({queryKey: ['channels'], queryFn: listChannels});
  const plans = useQuery({queryKey: ['plans'], queryFn: () => listPlans()});
  const pricing = useQuery({queryKey: ['pricing'], queryFn: getPricing});
  const pricingConfig = useQuery({queryKey: ['pricing-config'], queryFn: getPricingConfig});
  const daily = useQuery({queryKey: ['reconcile-daily'], queryFn: getReconcileDaily});
  const hourly = useQuery({queryKey: ['reconcile-hourly'], queryFn: getReconcileHourly});
  const unpaired = useQuery({queryKey: ['reconcile-unpaired'], queryFn: getReconcileUnpaired});

  const capItems = capabilities.data?.items ?? [];
  const publishedCapabilities = capItems.filter(item => item.status === 'published').length;
  const draftCapabilities = capItems.filter(item => item.status === 'draft').length;
  const expertItems = experts.data?.items ?? [];
  const publishedExperts = expertItems.filter(item => item.status === 'published').length;
  const draftExperts = expertItems.filter(item => item.status === 'draft').length;
  const channelItems = channels.data ?? [];
  const activeChannels = channelItems.filter(item => item.status === 'active').length;
  const onSalePlans = (plans.data ?? []).filter(plan => plan.status === 'published').length;
  const frozenSubjects = hourly.data?.frozen_subjects ?? [];
  const violations = daily.data?.violations ?? [];

  const loading = capabilities.isLoading || experts.isLoading || channels.isLoading;

  const todos = [
    ...capItems
      .filter(item => item.status === 'draft')
      .map(item => ({kind: 'draft' as const, text: `制品「${item.display_name}」待上传/发布`, path: '/ops/catalog'})),
    ...expertItems
      .filter(item => item.status === 'draft')
      .map(item => ({kind: 'draft' as const, text: `专家「${item.display_name}」待发布`, path: '/ops/experts'})),
    ...violations.map(text => ({kind: 'failed' as const, text: `每日对账差异：${text}`, path: '/ops/reconcile'})),
    ...frozenSubjects.map(subject => ({
      kind: 'failed' as const,
      text: `冻结主体 ${subject.owner_type}/${subject.owner_id}（v${subject.version}）`,
      path: '/ops/reconcile',
    })),
  ];

  return (
    <>
      <PageHeader
        title="运营概览"
        description="供给侧与治理健康的元数据级总览（只读源指标，不含正文）"
      />
      {(daily.error || hourly.error || unpaired.error) && (
        <Alert
          type="error"
          showIcon
          style={{marginBottom: token.marginLG}}
          title="治理指标部分读取失败（服务端错误体为准），其余指标不受影响。"
        />
      )}
      <Flex vertical gap={token.marginLG}>
        <Flex gap={token.marginLG} wrap="wrap">
          <MetricCard
            label="已发布制品"
            value={capabilities.isLoading ? '—' : publishedCapabilities}
            loading={capabilities.isLoading}
            onClick={() => navigate('/ops/catalog')}
            hint="市场供给"
          />
          <MetricCard
            label="草稿制品"
            value={capabilities.isLoading ? '—' : draftCapabilities}
            loading={capabilities.isLoading}
            onClick={() => navigate('/ops/catalog')}
            hint="待发布"
          />
          <MetricCard
            label="已发布专家"
            value={experts.isLoading ? '—' : publishedExperts}
            loading={experts.isLoading}
            onClick={() => navigate('/ops/experts')}
            hint="市场供给"
          />
          <MetricCard
            label="草稿专家"
            value={experts.isLoading ? '—' : draftExperts}
            loading={experts.isLoading}
            onClick={() => navigate('/ops/experts')}
            hint="待发布"
          />
          <MetricCard
            label="模型渠道"
            value={channels.isLoading ? '—' : `${activeChannels} / ${channelItems.length}`}
            suffix="启用"
            loading={channels.isLoading}
            onClick={() => navigate('/ops/model/channels')}
            hint="启用 / 总数"
          />
          <MetricCard
            label="生效价格版本"
            value={pricing.data?.rate_version ?? '—'}
            loading={pricing.isLoading}
            onClick={() => navigate('/ops/model/prices')}
            hint="rate_version"
          />
          <MetricCard
            label="在售套餐"
            value={plans.isLoading ? '—' : onSalePlans}
            loading={plans.isLoading}
            onClick={() => navigate('/ops/plan')}
            hint="已发布套餐数"
          />
          <MetricCard
            label="公告提前天数"
            value={pricingConfig.data?.announce_lead_days ?? '—'}
            suffix="天"
            loading={pricingConfig.isLoading}
            hint="价格变更公告窗口"
          />
          <MetricCard
            label="每日对账"
            value={daily.data ? (daily.data.healthy ? '恒等' : '差异') : '—'}
            loading={daily.isLoading}
            onClick={() => navigate('/ops/reconcile')}
            hint={daily.data?.healthy ? '恒等通过' : `${violations.length} 条差异`}
          />
          <MetricCard
            label="冻结主体"
            value={hourly.isLoading ? '—' : frozenSubjects.length}
            loading={hourly.isLoading}
            onClick={() => navigate('/ops/reconcile')}
            hint="按小时口径"
          />
          <MetricCard
            label="未配对告警"
            value={unpaired.isLoading ? '—' : (unpaired.data?.total ?? 0)}
            loading={unpaired.isLoading}
            onClick={() => navigate('/ops/reconcile')}
            hint="计量关联缺失"
          />
        </Flex>
        <Flex gap={token.marginLG} wrap="wrap" align="flex-start">
          <Card title="待办" style={{flex: 2, minWidth: 320}}>
            <List
              size="small"
              dataSource={todos.slice(0, 8)}
              locale={{emptyText: <Typography.Text type="secondary">暂无待办</Typography.Text>}}
              renderItem={item => (
                <List.Item
                  style={{cursor: 'pointer'}}
                  onClick={() => navigate(item.path)}>
                  <Flex align="center" gap={token.marginSM} justify="flex-start">
                    <StatusTag status={item.kind === 'draft' ? 'draft' : 'failed'} />
                    <Typography.Text ellipsis style={{maxWidth: 480}}>
                      {item.text}
                    </Typography.Text>
                  </Flex>
                </List.Item>
              )}
            />
          </Card>
          <Card title="快捷入口" style={{flex: 1, minWidth: 240}}>
            <List
              size="small"
              dataSource={[
                {label: '上传制品版本', path: '/ops/catalog'},
                {label: '发布专家定义', path: '/ops/experts'},
                {label: '调整价格与倍率', path: '/ops/model/prices'},
                {label: '打开对账看板', path: '/ops/reconcile'},
              ]}
              renderItem={item => (
                <List.Item style={{cursor: 'pointer'}} onClick={() => navigate(item.path)}>
                  <Typography.Link>{item.label}</Typography.Link>
                </List.Item>
              )}
            />
          </Card>
        </Flex>
        <Card title="对账差异明细（每日口径）">
          <DataTable
            size="compact"
            rowKey={(_, index) => String(index)}
            columns={[{title: '差异描述', dataIndex: 'text', key: 'text', ellipsis: true}]}
            dataSource={violations.map(text => ({text}))}
            loading={daily.isLoading}
            emptyText="每日对账恒等，无差异"
          />
        </Card>
      </Flex>
    </>
  );
}
