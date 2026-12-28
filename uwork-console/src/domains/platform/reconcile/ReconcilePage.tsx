// 对账看板（US-PLT-16 运营半边）：三口径分组＋按 reply_id 明细下钻＋每月口径页签
// （阶段 4 T11 承接：UTC 自然月、四列分列、代开不入收入——§5.5.3 Q-5；T15：月份经
// DatePicker（YYYY-MM 由组件保证，不再自由文本逐键触发请求）＋读取失败渲染错误态）。

import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, Button, Card, DatePicker, Input, Space, Table, Tabs, Tag, Typography, theme} from 'antd';
import {useState} from 'react';
import {request, ApiRequestError} from '@/api/http';
import SubjectActions from './SubjectActions';
import PageHeader from '@/components/PageHeader';
import DataTable, {numericCell} from '@/components/DataTable';
import StatusTag from '@/components/StatusTag';

interface DailyView {
  healthy: boolean;
  violations: string[];
  note?: string;
}

interface HourlyView {
  healthy: boolean;
  alerts: string[];
  frozen_subjects: Array<{owner_type: string; owner_id: string; version: number}>;
  note?: string;
}

interface UnpairedView {
  items: Array<{
    request_id: string;
    reply_id: string;
    owner_type: string;
    owner_id: string;
    model_id: string;
    created_at: string;
  }>;
  total: number;
  note?: string;
}

interface MonthlyView {
  month: string;
  order_revenue: string;
  user_charged_credits: string;
  platform_covered_credits: string;
  upstream_cost: Array<{currency: string; cost: string}>;
  transition_grants_excluded_from_revenue: number;
}

function MonthlyPanel() {
  const {token} = theme.useToken();
  const now = new Date();
  const [month, setMonth] = useState(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`);
  const monthly = useQuery({
    queryKey: ['reconcile-monthly', month],
    queryFn: () => request<MonthlyView>(`/api/v1/admin/reconcile/monthly?month=${month}`),
    retry: false,
  });
  return (
    <>
      <Space style={{marginBottom: token.margin}} wrap>
        {/* picker="month" 输出 YYYY-MM（组件保证格式）；选完才触发一次请求，无逐键触发 */}
        <DatePicker
          picker="month"
          allowClear={false}
          placeholder="选择 UTC 月"
          onChange={(_, dateString) => {
            if (typeof dateString === 'string' && dateString) {
              setMonth(dateString);
            }
          }}
        />
        <Tag>月份＝UTC 自然月；订单收入按 fulfillment_at 归集；过渡代开不入收入</Tag>
      </Space>
      {monthly.isError && (
        <Alert
          type="error"
          showIcon
          style={{marginBottom: token.margin}}
          title="每月口径读取失败"
          description={
            monthly.error instanceof ApiRequestError
              ? monthly.error.problem.detail ?? `HTTP ${monthly.error.problem.status}`
              : '请检查网络后重试'
          }
        />
      )}
      <DataTable
        size="small"
        pagination={false}
        rowKey="month"
        dataSource={monthly.data ? [monthly.data] : []}
        columns={[
          {title: '月份', dataIndex: 'month'},
          {title: '月度订单收入', dataIndex: 'order_revenue', align: 'right', onCell: numericCell},
          {title: '用户实扣（积分）', dataIndex: 'user_charged_credits', align: 'right', onCell: numericCell},
          {title: '平台承担尾差（积分）', dataIndex: 'platform_covered_credits', align: 'right', onCell: numericCell},
          {
            title: '上游成本（原币）',
            dataIndex: 'upstream_cost',
            render: (rows: Array<{currency: string; cost: string}>) =>
              rows.length === 0 ? '-' : rows.map(r => `${r.cost} ${r.currency}`).join('；'),
          },
          {
            title: '代开（不入收入，审计可查）',
            dataIndex: 'transition_grants_excluded_from_revenue',
            align: 'right',
            onCell: numericCell,
          },
        ]}
      />
    </>
  );
}

export default function ReconcilePage() {
  const queryClient = useQueryClient();
  const [replyId, setReplyId] = useState('');
  const daily = useQuery({
    queryKey: ['reconcile-daily'],
    queryFn: () => request<DailyView>('/api/v1/admin/reconcile/daily'),
  });
  const hourly = useQuery({
    queryKey: ['reconcile-hourly'],
    queryFn: () => request<HourlyView>('/api/v1/admin/reconcile/hourly'),
  });
  const unpaired = useQuery({
    queryKey: ['reconcile-unpaired'],
    queryFn: () => request<UnpairedView>('/api/v1/admin/reconcile/unpaired'),
  });
  const detail = useQuery({
    queryKey: ['reconcile-round', replyId],
    queryFn: () =>
      request<Record<string, unknown>>(`/api/v1/admin/reconcile/rounds/${encodeURIComponent(replyId)}`),
    enabled: replyId.length > 0,
  });

  const refreshAll = () => {
    queryClient.invalidateQueries({queryKey: ['reconcile-daily']});
    queryClient.invalidateQueries({queryKey: ['reconcile-hourly']});
  };

  return (
    <>
    <PageHeader
      title="对账看板"
      description="每月口径＋三口径分组（每日恒等／每小时冻结／未配对）＋按 reply_id 轮次下钻（元数据级口径）"
    />
    <Card>
      <Tabs
        defaultActiveKey="daily"
        items={[
          {
            key: 'monthly',
            label: '每月口径',
            children: <MonthlyPanel />,
          },
          {
            key: 'daily',
            label: '每日恒等',
            children: (
              <>
                <HealthTag healthy={daily.data?.healthy} />
                <Alert type="info" showIcon title={daily.data?.note} />
                <ul style={{marginTop: 'var(--ant-margin-xs)'}}>
                  {(daily.data?.violations ?? []).map(violation => (
                    <li key={violation}>{violation}</li>
                  ))}
                </ul>
              </>
            ),
          },
          {
            key: 'hourly',
            label: '每小时差异',
            children: (
              <>
                <HealthTag healthy={hourly.data?.healthy} />
                <Alert type="info" showIcon title={hourly.data?.note} />
                {(hourly.data?.frozen_subjects ?? []).length > 0 && (
                  <Table
                    style={{marginTop: 'var(--ant-margin-xs)'}}
                    size="small"
                    rowKey={row => row.owner_type + row.owner_id}
                    dataSource={hourly.data?.frozen_subjects ?? []}
                    pagination={false}
                    columns={[
                      {title: '主体', key: 'subject', render: (_, r) => `${r.owner_type}/${r.owner_id}`},
                      {title: '状态', dataIndex: 'status', render: () => <StatusTag status="frozen" />},
                      {title: 'version', dataIndex: 'version'},
                      {
                        title: '操作',
                        key: 'actions',
                        render: (_, row) => (
                          <SubjectActions
                            ownerType={row.owner_type}
                            ownerId={row.owner_id}
                            onChanged={refreshAll}
                          />
                        ),
                      },
                    ]}
                  />
                )}
              </>
            ),
          },
          {
            key: 'unpaired',
            label: '未配对清单',
            children: (
              <>
                <Alert type="info" showIcon title={unpaired.data?.note} />
                <Table
                  style={{marginTop: 'var(--ant-margin-xs)'}}
                  size="small"
                  rowKey="request_id"
                  dataSource={unpaired.data?.items ?? []}
                  pagination={{pageSize: 20, total: unpaired.data?.total ?? 0}}
                  columns={[
                    {title: 'request_id', dataIndex: 'request_id'},
                    {title: 'reply_id', dataIndex: 'reply_id'},
                    {title: '主体', key: 's', render: (_, r) => `${r.owner_type}/${r.owner_id}`},
                    {title: '模型', dataIndex: 'model_id'},
                    {title: '时间', dataIndex: 'created_at'},
                  ]}
                />
              </>
            ),
          },
          {
            key: 'round',
            label: '轮次明细（reply_id 下钻）',
            children: (
              <>
                <Space>
                  <Input
                    placeholder="reply_id"
                    style={{width: CONTROLS.fieldLg}}
                    value={replyId}
                    onChange={e => setReplyId(e.target.value)}
                  />
                  <Button disabled={replyId.length === 0} onClick={() => detail.refetch()}>
                    查询三源明细
                  </Button>
                </Space>
                {detail.data && (
                  <Typography.Paragraph
                    code
                    style={{marginTop: 'var(--ant-margin-sm)', maxHeight: 480, overflow: 'auto', whiteSpace: 'pre'}}>
                    {JSON.stringify(detail.data, null, 2)}
                  </Typography.Paragraph>
                )}
              </>
            ),
          },
        ]}
      />
    </Card>
    </>
  );
}

function HealthTag({healthy}: {healthy?: boolean}) {
  // 健康态＝对勾/叉形图标 + 颜色共同表达（StatusTag 单源，§6.1）
  return <StatusTag status={healthy ? 'published' : 'failed'} label={healthy ? '健康' : '存在差异'} />;
}