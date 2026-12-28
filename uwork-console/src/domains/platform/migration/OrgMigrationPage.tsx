// 组织迁入看板（US-PLT-12）：本页落迁入核验、重发与完成；组织域能力单独交付。
// 请求状态机（2026-11-29 整改）：输入只更新本地 state 不触发请求；「查看看板」显式提交；
// 输入变化取消在途查询；错误行内可见并可重试/清空（O1/O2）。

import StatusTag from '@/components/StatusTag';
import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Input, Space, Table} from 'antd';
import {useState} from 'react';
import {request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import DataTable, {numericCell} from '@/components/DataTable';
import HelpDrawer from '@/components/HelpDrawer';
import MetricCard from '@/components/MetricCard';
import {MetricGrid} from '@/components/MetricGrid';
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
  const [submittedOrgId, setSubmittedOrgId] = useState('');
  const [confirming, setConfirming] = useState<'resend' | 'complete' | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const dashboard = useQuery({
    queryKey: ['org-migration', submittedOrgId],
    queryFn: () => request<Dashboard>(`/api/v1/admin/org-migrations/${submittedOrgId}`),
    enabled: submittedOrgId.length > 0,
  });

  const pendingRows = (dashboard.data?.board ?? []).filter(row => row.status === 'pending');

  const onOrgIdChange = (value: string) => {
    setOrgId(value);
    // 输入变化即取消在途查询，防止过期结果竞态（O2）
    if (submittedOrgId.length > 0) {
      void queryClient.cancelQueries({queryKey: ['org-migration']});
    }
  };

  const submitQuery = () => {
    const id = orgId.trim();
    if (id.length === 0) {
      return;
    }
    setSubmittedOrgId(id);
  };

  const clearQuery = () => {
    setOrgId('');
    setSubmittedOrgId('');
  };

  const resend = async () => {
    await request(`/api/v1/admin/org-migrations/${submittedOrgId}/resend-pending`, {
      method: 'POST',
      body: {invitation_ids: pendingRows.filter(r => r.resend_count < 3).map(r => r.invitation_id)},
    });
    message.success('已对未响应者重发（单邀请 ≤3 次）');
    setConfirming(null);
    queryClient.invalidateQueries({queryKey: ['org-migration', submittedOrgId]});
  };

  const complete = async () => {
    await request(`/api/v1/admin/org-migrations/${submittedOrgId}/complete`, {method: 'POST'});
    message.success('已标记迁入完成（审计留痕）');
    setConfirming(null);
    queryClient.invalidateQueries({queryKey: ['org-migration', submittedOrgId]});
  };

  return (
    <Space orientation="vertical" size={16} style={{width: '100%'}}>
      <PageHeader
        title="组织迁入"
        description="迁移工具：按组织 ID 查询名单与迁移水位（重发/完成走二次确认）"
        actions={<Button onClick={() => setHelpOpen(true)}>帮助</Button>}
      />
      <Card>
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 'var(--ant-margin)'}}
          title="本页提供迁入核验看板、重发（≤3 次）与标记完成；建组织引导、组织套餐/席位开通与 CSV 批量邀请暂不可用。不迁移旧组织体与用户数据（成员一律新注册）。"
        />
        <Space wrap>
          <Input
            placeholder="组织 ID"
            style={{maxWidth: CONTROLS.fieldLg}}
            value={orgId}
            onChange={e => onOrgIdChange(e.target.value)}
            onPressEnter={submitQuery}
          />
          <Button type="primary" onClick={submitQuery} disabled={orgId.trim().length === 0}>
            查看看板
          </Button>
        </Space>
      </Card>
      {dashboard.isError && (
        <Alert
          type="error"
          showIcon
          title={
            dashboard.error instanceof Error
              ? dashboard.error.message
              : '查询失败，请稍后重试'
          }
          action={
            <Space>
              <Button size="small" autoInsertSpace={false} onClick={() => void dashboard.refetch()}>
                重试
              </Button>
              <Button size="small" autoInsertSpace={false} onClick={clearQuery}>
                清空
              </Button>
            </Space>
          }
        />
      )}
      {dashboard.data && (
        <>
          <Card
            size="small"
            title={`核验看板 · ${dashboard.data.organization.name}`}
            extra={
              dashboard.data.migration_completed ? (
                <StatusTag status="published" label="迁入已完成" />
              ) : (
                <Space>
                  <a onClick={() => setConfirming('resend')}>重发未响应（≤3 次）</a>
                  <a onClick={() => setConfirming('complete')}>标记迁入完成</a>
                </Space>
              )
            }>
            <MetricGrid columns={4}>
              <MetricCard label="名单" value={dashboard.data.summary.listed} />
              <MetricCard label="已加入" value={dashboard.data.summary.joined} />
              <MetricCard label="待响应" value={dashboard.data.summary.pending} />
              <MetricCard label="席位" value={dashboard.data.summary.seats} />
            </MetricGrid>
          </Card>
          <Card size="small" title="名单 vs 已加入 vs 席位差异">
            <DataTable<BoardRow>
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
                    <StatusTag status={value} />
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
                    value >= 3 ? (
                      <StatusTag status="failed" label={`${value}（已达上限，回告客户负责人）`} />
                    ) : (
                      value
                    ),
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
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} title="组织迁入帮助">
        前置条件：持有迁移方提供的组织 ID；本页不建组织，旧组织体与用户数据不迁移（成员一律新注册）。
        操作顺序：①输入组织 ID 点击「查看看板」；②核对名单/已加入/席位差异；③对未响应者执行
        「重发未响应」（单邀请上限 3 次，超限名单回告客户负责人）；④全部加入后「标记迁入完成」。
        失败恢复：组织不存在或查询失败时按行内错误重试或清空重填。影响面：重发经统一邮件管道
        （未配置时走 dev 兜底）；标记完成写入审计且为终态，不删除任何邀请与成员记录。
      </HelpDrawer>
    </Space>
  );
}