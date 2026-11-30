// 运营概览页（console-ui.md §7.1；UI-5）：域首页——只读源指标卡网格 + 待办 + 快捷入口。
// 数据约束：只调列表/只读 GET（capability-market/experts/channels/plans/pricing/
// reconcile daily·hourly·unpaired）；禁能力/专家 detail（人设/bindings 正文）与 POST 探活（副作用）；
// 指标元数据级，不含会话正文/提示词/文件正文（REQ-QUALITY-04）。

import {CONTROLS} from '@/theme/controls';
import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Card, Flex, Listy, Typography, theme} from 'antd';
import {useId} from 'react';
import {useNavigate} from 'react-router';
import DataTable from '@/components/DataTable';
import MetricCard from '@/components/MetricCard';
import {MetricGrid} from '@/components/MetricGrid';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {listCapabilities, type CapabilityKind} from '@/api/catalog';
import {listExperts} from '@/api/expert';
import {listChannels, getPricing} from '@/api/model';
import {listPlans} from '@/api/plan';
import {getReconcileDaily, getReconcileHourly, getReconcileUnpaired} from '@/api/reconcile';
import {capabilityMeta, capabilityTab} from '../capability/capabilityMeta';

function capabilityMarketPath(kind: CapabilityKind) {
  return `/ops/capability-market?tab=${capabilityTab(kind)}`;
}

export default function OverviewPage() {
  const navigate = useNavigate();
  const {token} = theme.useToken();
  const metricGroupId = useId();

  const capabilities = useQuery({queryKey: ['capabilities', '', ''], queryFn: () => listCapabilities()});
  const experts = useQuery({queryKey: ['experts'], queryFn: () => listExperts()});
  const channels = useQuery({queryKey: ['channels'], queryFn: listChannels});
  const plans = useQuery({queryKey: ['plans'], queryFn: () => listPlans()});
  const pricing = useQuery({queryKey: ['pricing'], queryFn: getPricing});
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
  const onSalePlans = (plans.data ?? []).filter(plan => plan.status === 'active').length;
  const frozenSubjects = hourly.data?.frozen_subjects ?? [];
  const violations = daily.data?.violations ?? [];
  const unpairedTotal = unpaired.data?.total ?? 0;
  const governanceAlert = daily.isError || hourly.isError || unpaired.isError
    || (daily.data != null && !daily.data.healthy) || frozenSubjects.length > 0 || unpairedTotal > 0;

  // 数据新鲜度（O14）：最早成功源的数据截至时间；无成功源显示「等待数据」
  const updatedAts = [capabilities, experts, channels, plans, pricing, daily, hourly, unpaired]
    .map(query => query.dataUpdatedAt)
    .filter(at => at > 0);
  const dataAsOf = updatedAts.length > 0 ? new Date(Math.min(...updatedAts)) : null;

  const metricGroups = [
    {
      key: 'supply',
      title: '市场供给',
      alert: false,
      items: [
        <MetricCard key="published-capabilities" label="已发布能力" value={capabilities.isLoading ? '—' : publishedCapabilities} loading={capabilities.isLoading} onClick={() => navigate('/ops/capability-market')} hint="插件 / 技能 / 连接器" />,
        <MetricCard key="draft-capabilities" label="草稿能力" value={capabilities.isLoading ? '—' : draftCapabilities} loading={capabilities.isLoading} onClick={() => navigate('/ops/capability-market')} hint="待发布" />,
        <MetricCard key="published-experts" label="已发布专家" value={experts.isLoading ? '—' : publishedExperts} loading={experts.isLoading} onClick={() => navigate('/ops/experts')} hint="市场供给" />,
        <MetricCard key="draft-experts" label="草稿专家" value={experts.isLoading ? '—' : draftExperts} loading={experts.isLoading} onClick={() => navigate('/ops/experts')} hint="待发布" />,
      ],
    },
    {
      key: 'commercial',
      title: '模型商业化',
      alert: false,
      items: [
        <MetricCard key="channels" label="模型渠道" value={channels.isLoading ? '—' : `${activeChannels} / ${channelItems.length}`} suffix="启用" loading={channels.isLoading} onClick={() => navigate('/ops/model/channels')} hint="启用 / 总数" />,
        <MetricCard key="pricing" label="生效价格版本" value={pricing.data?.rate_version ?? '—'} loading={pricing.isLoading} onClick={() => navigate('/ops/models')} hint="价格版本" />,
        <MetricCard key="plans" label="在售套餐" value={plans.isLoading ? '—' : onSalePlans} loading={plans.isLoading} onClick={() => navigate('/ops/plan')} hint="在售套餐数" />,
      ],
    },
    {
      key: 'governance',
      title: '治理风险',
      alert: governanceAlert,
      items: [
        <MetricCard key="daily" label="每日对账" value={daily.data ? (daily.data.healthy ? '恒等' : '差异') : '—'} loading={daily.isLoading} onClick={() => navigate('/ops/reconcile')} hint={daily.data?.healthy ? '恒等通过' : `${violations.length} 条差异`} emphasis={daily.isError || (daily.data != null && !daily.data.healthy)} />,
        <MetricCard key="frozen" label="冻结主体" value={hourly.isLoading ? '—' : frozenSubjects.length} loading={hourly.isLoading} onClick={() => navigate('/ops/reconcile')} hint="按小时口径" emphasis={hourly.isError || frozenSubjects.length > 0} />,
        <MetricCard key="unpaired" label="未配对告警" value={unpaired.isLoading ? '—' : unpairedTotal} loading={unpaired.isLoading} onClick={() => navigate('/ops/reconcile')} hint="计量关联缺失" emphasis={unpaired.isError || unpairedTotal > 0} />,
      ],
    },
  ];

  const todos = [
    ...capItems
      .filter(item => item.status === 'draft')
      .map(item => ({
        kind: 'draft' as const,
        text: `${capabilityMeta(item.kind).label}「${item.display_name}」待上传/发布`,
        path: capabilityMarketPath(item.kind),
      })),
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
          title="治理指标部分读取失败（服务端错误体为准），其余指标不受影响；部分源非最新。"
        />
      )}
      <Typography.Text type="secondary" style={{display: 'block', marginBottom: token.marginLG}}>
        {dataAsOf
          ? `数据截至 ${dataAsOf.toLocaleTimeString('zh-CN', {hour12: false})}（最早成功源）`
          : '等待数据'}
      </Typography.Text>
      <Flex vertical gap={token.marginLG}>
        {metricGroups.map(group => (
          <section key={group.key} aria-labelledby={`${metricGroupId}-${group.key}`}>
            <Flex align="center" gap={token.marginSM} style={{marginBottom: token.marginMD}}>
              <Typography.Title level={2} id={`${metricGroupId}-${group.key}`} style={{margin: 0}}>
                {group.title}
              </Typography.Title>
              {group.alert && <StatusTag status="failed" label="需关注" />}
            </Flex>
            <MetricGrid columns={group.items.length === 3 ? 3 : 4}>
              {group.items}
            </MetricGrid>
          </section>
        ))}
        <Flex gap={token.marginLG} wrap="wrap" align="flex-start">
          <Card title="待办" style={{flex: 2, minWidth: 'min(320px, 100%)'}}>
            {todos.length === 0 ? (
              <Typography.Text type="secondary">暂无待办</Typography.Text>
            ) : (
              <Listy
                items={todos.slice(0, 8)}
                rowKey={(_, index) => `todo-${index}`}
                itemRender={item => (
                  // 键盘可达（T10）：真实链接按钮替换可点击 div
                  <Button type="link" style={{paddingInline: 0, height: 'auto'}} onClick={() => navigate(item.path)}>
                    <StatusTag status={item.kind === 'draft' ? 'draft' : 'failed'} />
                    <Typography.Text ellipsis style={{maxWidth: CONTROLS.measure}}>
                      {item.text}
                    </Typography.Text>
                  </Button>
                )}
              />
            )}
          </Card>
          <Card title="快捷入口" style={{flex: 1, minWidth: 'min(240px, 100%)'}}>
            <Listy
              items={[
                {label: '上传能力版本', path: '/ops/capability-market?tab=plugins'},
                {label: '发布专家定义', path: '/ops/experts'},
                {label: '配置模型与价格', path: '/ops/models'},
                {label: '打开对账看板', path: '/ops/reconcile'},
              ]}
              rowKey={item => item.path}
              itemRender={item => (
                <Typography.Link style={{display: 'block'}} onClick={() => navigate(item.path)}>
                  {item.label}
                </Typography.Link>
              )}
            />
          </Card>
        </Flex>
        <Card title="对账差异明细（每日口径）">
          <DataTable
            size="compact"
            rowKey="key"
            columns={[{title: '差异描述', dataIndex: 'text', key: 'text', ellipsis: true}]}
            dataSource={violations.map((text, index) => ({key: `daily-${index}`, text}))}
            loading={daily.isLoading}
            emptyText="每日对账恒等，无差异"
          />
        </Card>
      </Flex>
    </>
  );
}
