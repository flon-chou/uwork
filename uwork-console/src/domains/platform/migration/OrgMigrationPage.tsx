// 组织迁入看板（US-PLT-12）：本页落迁入核验、重发与完成；组织域能力单独交付。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Input, Space, Statistic, Table, Tag} from 'antd';
import {useState} from 'react';
import {request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import {numericCell} from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';

interface BoardRow {
  invitation_id: string;
  invited_email: string;
  status: string;
  joined: boolean;
  resend_count: number;
}

interface Dashboard {
  organization: {id: string; name: string; status: string};
  summary: {listed: number; joined: number; pending: number; seats: number};
  board: BoardRow[];
  migration_completed: boolean;
}

export default function OrgMigrationPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const queryClient = useQueryClient();
  const [orgId, setOrgId] = useState('');
  const [confirming, setConfirming] = useState<'resend' | 'complete' | null>(null);
  const dashboard = useQuery({
    queryKey: ['org-migration', orgId],
    queryFn: () => request<Dashboard>(`/api/v1/admin/org-migrations/${orgId}`),
    enabled: orgId.length > 0,
  });

  const pendingRows = (dashboard.data?.board ?? []).filter(row => row.status === 'pending');

  const resend = async () => {
    await request(`/api/v1/admin/org-migrations/${orgId}/resend-pending`, {
      method: 'POST',
      body: {invitation_ids: pendingRows.filter(r => r.resend_count < 3).map(r => r.invitation_id)},
    });
    message.success('已对未响应者重发（单邀请 ≤3 次）');
    setConfirming(null);
    queryClient.invalidateQueries({queryKey: ['org-migration', orgId]});
  };

  const complete = async () => {
    await request(`/api/v1/admin/org-migrations/${orgId}/complete`, {method: 'POST'});
    message.success('已标记迁入完成（审计留痕）');
    setConfirming(null);
    queryClient.invalidateQueries({queryKey: ['org-migration', orgId]});
  };

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <PageHeader
        title="组织迁入"
        description="迁移工具：按组织 ID 查询名单与迁移水位（重发/完成走二次确认）"
      />
      <Card>
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 16}}
          title="本页提供迁入核验看板、重发（≤3 次）与标记完成；建组织引导、组织套餐/席位开通与 CSV 批量邀请暂不可用。不迁移旧组织体与用户数据（成员一律新注册）。"
        />
        <Space>
          <Input
            placeholder="组织 ID"
            style={{width: 200}}
            value={orgId}
            onChange={e => setOrgId(e.target.value)}
          />
          <Button onClick={() => dashboard.refetch()} disabled={orgId.length === 0}>
            查看看板
          </Button>
        </Space>
      </Card>
      {dashboard.data && (
        <>
          <Card
            size="small"
            title={`核验看板 · ${dashboard.data.organization.name}`}
            extra={
              dashboard.data.migration_completed ? (
                <Tag color="green">迁入已完成</Tag>
              ) : (
                <Space>
                  <a onClick={() => setConfirming('resend')}>重发未响应（≤3 次）</a>
                  <a onClick={() => setConfirming('complete')}>标记迁入完成</a>
                </Space>
              )
            }>
            <Space size={32}>
              <Statistic title="名单" value={dashboard.data.summary.listed} />
              <Statistic title="已加入" value={dashboard.data.summary.joined} />
              <Statistic title="待响应" value={dashboard.data.summary.pending} />
              <Statistic title="席位" value={dashboard.data.summary.seats} />
            </Space>
          </Card>
          <Card size="small" title="名单 vs 已加入 vs 席位差异">
            <Table<BoardRow>
              rowKey="invitation_id"
              size="small"
              dataSource={dashboard.data.board}
              pagination={false}
              columns={[
                {title: '邮箱', dataIndex: 'invited_email', key: 'email'},
                {
                  title: '状态',
                  dataIndex: 'status',
                  key: 'status',
                  render: (value: string) => (
                    <Tag color={value === 'accepted' ? 'green' : 'orange'}>{value}</Tag>
                  ),
                },
                {
                  title: '已加入',
                  dataIndex: 'joined',
                  key: 'joined',
                  render: (value: boolean) => (value ? '是' : '否'),
                },
                {
                  title: '重发计数（≤3）',
                  dataIndex: 'resend_count',
                  key: 'resend',
                  align: 'right',
                  onCell: numericCell,
                  render: (value: number) =>
                    value >= 3 ? <Tag color="red">{value}（已达上限，回告客户负责人）</Tag> : value,
                },
              ]}
            />
          </Card>
        </>
      )}
      <ConfirmChange
        open={confirming === 'resend'}
        title="重发未响应邀请"
        diffRows={[{field: '重发对象', after: `${pendingRows.length} 个待响应邀请`}]}
        impact={[
          '单邀请重发上限 3 次，超限名单回告客户方负责人',
          '邮件经统一管道发送（未配置时走 dev 兜底）',
        ]}
        onConfirm={resend}
        onCancel={() => setConfirming(null)}
      />
      <ConfirmChange
        open={confirming === 'complete'}
        title="标记迁入完成"
        diffRows={[{field: '迁入状态', before: '进行中', after: '已完成'}]}
        impact={['标记后看板进入终态（审计留痕）', '不删除任何邀请与成员记录']}
        onConfirm={complete}
        onCancel={() => setConfirming(null)}
      />
    </Space>
  );
}