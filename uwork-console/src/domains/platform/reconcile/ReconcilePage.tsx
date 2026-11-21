// 对账看板（US-PLT-16 运营半边）：三口径分组＋按 reply_id 明细下钻。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, Button, Card, Input, Space, Table, Tabs, Tag, Typography} from 'antd';
import {useState} from 'react';
import {request} from '@/api/http';
import SubjectActions from './SubjectActions';
import PageHeader from '@/components/PageHeader';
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
      description="三口径分组（每日恒等／每小时冻结／未配对）＋按 reply_id 轮次下钻（元数据级口径）"
    />
    <Card>
      <Tabs
        items={[
          {
            key: 'daily',
            label: '每日恒等',
            children: (
              <>
                <HealthTag healthy={daily.data?.healthy} />
                <Alert type="info" showIcon title={daily.data?.note} />
                <ul style={{marginTop: 8}}>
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
                    style={{marginTop: 8}}
                    size="small"
                    rowKey={row => row.owner_type + row.owner_id}
                    dataSource={hourly.data?.frozen_subjects ?? []}
                    pagination={false}
                    columns={[
                      {title: '主体', key: 'subject', render: (_, r) => `${r.owner_type}/${r.owner_id}`},
                      {title: '状态', dataIndex: 'status', render: () => <Tag color="red">frozen</Tag>},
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
                  style={{marginTop: 8}}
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
                    style={{width: 280}}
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
                    style={{marginTop: 12, maxHeight: 480, overflow: 'auto', whiteSpace: 'pre'}}>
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