// 运营概览页（console-ui.md §7.1；UI-5）：月度经营 → 治理健康 → 风险/商业化 → 可收起对账明细。

import {CheckCircleFilled} from '@ant-design/icons';
import {CONTROLS} from '@/theme/controls';
import {useQuery} from '@tanstack/react-query';
import {Button, Card, Col, Collapse, Descriptions, Flex, Listy, Row, Select, Typography, theme} from 'antd';
import {useEffect, useState} from 'react';
import {useNavigate} from 'react-router';
import DataTable from '@/components/DataTable';
import MetricCard from '@/components/MetricCard';
import {MetricGrid} from '@/components/MetricGrid';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {listChannels, getPricing} from '@/api/model';
import {listPlans} from '@/api/plan';
import {getReconcileDaily, getReconcileHourly, getReconcileMonthly, getReconcileUnpaired} from '@/api/reconcile';

function currentUtcMonth() {
  const now = new Date();
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function recentMonthOptions() {
  const now = new Date();
  return Array.from({length: 12}, (_, index) => {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - index, 1));
    const value = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
    return {value, label: value};
  });
}

function HealthSignal({
  label,
  value,
  abnormal,
}: {
  label: string;
  value: string;
  abnormal: boolean;
}) {
  const {token} = theme.useToken();
  return (
    <Col span={8} style={{minWidth: 0}}>
      <Flex vertical gap={token.marginXS}>
        <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM, whiteSpace: 'nowrap'}}>
          {label}
        </Typography.Text>
        {abnormal ? (
          <StatusTag status="failed" label={value} />
        ) : (
          <Flex align="center" gap={token.marginXS}>
            <CheckCircleFilled style={{color: token.colorTextTertiary}} />
            <Typography.Text>{value}</Typography.Text>
          </Flex>
        )}
      </Flex>
    </Col>
  );
}

export default function OverviewPage() {
  const navigate = useNavigate();
  const {token} = theme.useToken();
  const [month, setMonth] = useState(currentUtcMonth);
  const [detailOpen, setDetailOpen] = useState(false);

  const channels = useQuery({queryKey: ['channels'], queryFn: listChannels});
  const plans = useQuery({queryKey: ['plans'], queryFn: () => listPlans()});
  const pricing = useQuery({queryKey: ['pricing'], queryFn: getPricing});
  const monthly = useQuery({queryKey: ['reconcile-monthly', month], queryFn: () => getReconcileMonthly(month)});
  const daily = useQuery({queryKey: ['reconcile-daily'], queryFn: getReconcileDaily});
  const hourly = useQuery({queryKey: ['reconcile-hourly'], queryFn: getReconcileHourly});
  const unpaired = useQuery({queryKey: ['reconcile-unpaired'], queryFn: getReconcileUnpaired});

  const channelItems = channels.data ?? [];
  const activeChannels = channelItems.filter(item => item.status === 'active').length;
  const channelModelCount = channelItems.reduce(
    (total, item) => total + (item.model_count ?? item.model_catalog.length),
    0,
  );
  const onSalePlans = (plans.data ?? []).filter(plan => plan.status === 'active').length;
  const frozenSubjects = hourly.data?.frozen_subjects ?? [];
  const violations = daily.data?.violations ?? [];
  const unpairedTotal = unpaired.data?.total ?? 0;
  const upstreamCosts = monthly.data?.upstream_cost ?? [];
  const upstreamCostValue = upstreamCosts.length === 0
    ? '—'
    : upstreamCosts.length === 1
      ? `${upstreamCosts[0]!.cost} ${upstreamCosts[0]!.currency}`
      : `${upstreamCosts.length} 种币种`;
  const upstreamCostHint = upstreamCosts.length > 1
    ? upstreamCosts.map(item => `${item.currency} ${item.cost}`).join('；')
    : '按上游币种展示';

  const updatedAts = [channels, plans, pricing, monthly, daily, hourly, unpaired]
    .map(query => query.dataUpdatedAt)
    .filter(at => at > 0);
  const dataAsOf = updatedAts.length > 0 ? new Date(Math.min(...updatedAts)) : null;

  useEffect(() => {
    if (violations.length > 0) {
      setDetailOpen(true);
    }
  }, [violations.length]);

  const todos = [
    ...violations.map(text => ({kind: 'failed' as const, text: `每日对账差异：${text}`, path: '/ops/reconcile'})),
    ...frozenSubjects.map(subject => ({
      kind: 'failed' as const,
      text: `冻结主体 ${subject.owner_type}/${subject.owner_id}（v${subject.version}）`,
      path: '/ops/reconcile',
    })),
    ...(unpairedTotal > 0
      ? [{kind: 'failed' as const, text: `未配对告警 ${unpairedTotal} 条`, path: '/ops/reconcile'}]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="运营概览"
        description="查看平台经营、上游成本与治理风险"
        actions={(
          <Select
            aria-label="账期"
            value={month}
            options={recentMonthOptions()}
            onChange={setMonth}
            style={{width: CONTROLS.selectorSm}}
          />
        )}
      />
      <Typography.Text type="secondary" style={{display: 'block', marginBottom: token.marginMD}}>
        {dataAsOf
          ? `数据截至 ${dataAsOf.toLocaleTimeString('zh-CN', {hour12: false})}（最早成功源）`
          : '等待数据'}
      </Typography.Text>
      <Flex vertical gap={token.marginLG}>
        <Card
          size="small"
          role="region"
          aria-label="治理健康摘要"
          styles={{body: {padding: token.paddingSM}}}>
          <Row gutter={[token.marginMD, 0]} align="middle">
            <HealthSignal
              label="每日对账"
              value={daily.isError ? '不可用' : daily.isLoading ? '读取中' : daily.data?.healthy ? '正常' : `${violations.length} 条差异`}
              abnormal={daily.isError || (daily.data != null && !daily.data.healthy)}
            />
            <HealthSignal
              label="冻结主体"
              value={hourly.isError ? '不可用' : hourly.isLoading ? '读取中' : frozenSubjects.length > 0 ? `${frozenSubjects.length} 个冻结` : '正常'}
              abnormal={hourly.isError || frozenSubjects.length > 0}
            />
            <HealthSignal
              label="未配对告警"
              value={unpaired.isError ? '不可用' : unpaired.isLoading ? '读取中' : unpairedTotal > 0 ? `${unpairedTotal} 条未配对` : '正常'}
              abnormal={unpaired.isError || unpairedTotal > 0}
            />
          </Row>
        </Card>

        <MetricGrid columns={4}>
          <MetricCard
            label="订单收入"
            value={monthly.isError ? '—' : monthly.data?.order_revenue ?? '—'}
            loading={monthly.isLoading}
            hint={monthly.isError ? '数据不可用' : `${month} 月度对账口径`}
            onClick={() => navigate('/ops/reconcile')}
          />
          <MetricCard
            label="用户实扣"
            value={monthly.isError ? '—' : monthly.data?.user_charged_credits ?? '—'}
            suffix="积分"
            loading={monthly.isLoading}
            hint={monthly.isError ? '数据不可用' : '用户实际扣减积分'}
            onClick={() => navigate('/ops/reconcile')}
          />
          <MetricCard
            label="平台承担尾差"
            value={monthly.isError ? '—' : monthly.data?.platform_covered_credits ?? '—'}
            suffix="积分"
            loading={monthly.isLoading}
            hint={monthly.isError ? '数据不可用' : '平台承担的计费尾差'}
            onClick={() => navigate('/ops/reconcile')}
          />
          <MetricCard
            label="上游成本"
            value={monthly.isError ? '—' : upstreamCostValue}
            loading={monthly.isLoading}
            hint={monthly.isError ? '数据不可用' : upstreamCostHint}
            onClick={() => navigate('/ops/reconcile')}
          />
        </MetricGrid>
        {monthly.data && (
          <Typography.Text type="secondary">
            本月过渡代开 {monthly.data.transition_grants_excluded_from_revenue} 笔，不计入订单收入。
          </Typography.Text>
        )}

        <Row gutter={[token.marginLG, token.marginLG]}>
          <Col xs={24} lg={16}>
            <Card title="风险待办">
              {todos.length === 0 ? (
                <Typography.Text type="secondary">暂无风险</Typography.Text>
              ) : (
                <Listy
                  items={todos.slice(0, 8)}
                  rowKey={(_, index) => `risk-${index}`}
                  itemRender={item => (
                    <Button type="link" style={{paddingInline: 0, height: 'auto'}} onClick={() => navigate(item.path)}>
                      <StatusTag status={item.kind} />
                      <Typography.Text ellipsis style={{maxWidth: CONTROLS.measure}}>
                        {item.text}
                      </Typography.Text>
                    </Button>
                  )}
                />
              )}
            </Card>
          </Col>
          <Col xs={24} lg={8}>
            <Card title="商业化概况">
              <Descriptions
                column={1}
                size="small"
                items={[
                  {key: 'channels', label: '启用渠道', children: channels.isError ? '数据不可用' : `${activeChannels} / ${channelItems.length}`},
                  {key: 'models', label: '渠道模型', children: channels.isError ? '数据不可用' : channelModelCount},
                  {key: 'pricing', label: '当前价格版本', children: pricing.isError ? '数据不可用' : `v${pricing.data?.rate_version ?? '—'}`},
                  {key: 'plans', label: '在售套餐', children: plans.isError ? '数据不可用' : onSalePlans},
                ]}
              />
            </Card>
          </Col>
        </Row>

        <Collapse
          activeKey={detailOpen ? ['diff'] : []}
          onChange={keys => setDetailOpen(keys.includes('diff'))}
          destroyOnHidden
          items={[{
            key: 'diff',
            label: `对账差异明细（${violations.length}）`,
            children: (
              <DataTable
                size="compact"
                rowKey="key"
                columns={[{title: '差异描述', dataIndex: 'text', key: 'text', ellipsis: true}]}
                dataSource={violations.map((text, index) => ({key: `daily-${index}`, text}))}
                loading={daily.isLoading}
                emptyText="账目一致，无差异"
              />
            ),
          }]}
        />
      </Flex>
    </>
  );
}
