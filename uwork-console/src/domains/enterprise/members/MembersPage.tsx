// 成员与邀请管理（console-ui §5.2 成员与额度组；US-ENT-02/03/04/05/17）：
// 成员列表（角色下拉二次确认/移除确认文案含「在途任务将先完成结算」）＋邀请管理子视图
// （单个/CSV 向导/模板下载/失败清单下载/四态/重发撤销）——不另立顶层路由。

import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Tabs,
  Tag,
  Upload,
  theme,
} from 'antd';
import type {ColumnsType} from 'antd/es/table';
import {useEffect, useState} from 'react';
import {
  createInvitation,
  fetchInvitations,
  fetchMembers,
  importInvitationsCsv,
  removeMember,
  resendInvitation,
  revokeInvitation,
  changeMemberRole,
} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import DataTable, {numericCell} from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {useMyOrganization} from '../workspace/WorkspacePage';

/** 角色变更弹窗（US-ENT-17：下拉二次确认语义；Radio 形态；next 随目标变更重置，防上次残留误提权）。 */
function RoleChangeModal({
  open,
  target,
  onClose,
  onConfirm,
}: {
  open: boolean;
  target: {accountId: string; email: string; role: string} | null;
  onClose: () => void;
  onConfirm: (role: 'admin' | 'member') => void;
}) {
  const [next, setNext] = useState<'admin' | 'member'>('member');
  // 每次打开＝目标当前角色（F-19：残留上次选择一次误点即提权——随 target 变更重置）
  useEffect(() => {
    if (open) {
      setNext(target?.role === 'admin' ? 'admin' : 'member');
    }
  }, [open, target]);
  return (
    <Modal
      open={open}
      title={target ? `变更 ${target.email} 的角色` : ''}
      okText="确认变更"
      okButtonProps={{danger: true}}
      onCancel={onClose}
      onOk={() => target && onConfirm(next)}
    >
      <Radio.Group
        value={next}
        onChange={e => setNext(e.target.value as 'admin' | 'member')}
        options={[
          {value: 'admin', label: 'admin（成员管理能力）'},
          {value: 'member', label: 'member（最小权限）'},
        ]}
      />
    </Modal>
  );
}

interface CsvReport {
  created: string[];
  reused: string[];
  already_member: string[];
  failed: Array<{line: string; email: string; reason: string}>;
}

function MembersTab({orgId, role}: {orgId: string; role: string}) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const members = useQuery({queryKey: ['org-members', orgId], queryFn: () => fetchMembers(orgId)});
  const [roleTarget, setRoleTarget] = useState<{accountId: string; email: string; role: string} | null>(null);
  const manager = role === 'owner' || role === 'admin';
  const columns: ColumnsType<{account_id: string; email: string; role: string; status: string; membership_version: number}> = [
    {title: '邮箱', dataIndex: 'email'},
    {title: '角色', dataIndex: 'role', render: value => <Tag>{value}</Tag>},
    {title: '状态', dataIndex: 'status', render: value => <StatusTag status={value} />},
    {title: '成员版本', dataIndex: 'membership_version', align: 'right', onCell: numericCell},
    ...(manager
      ? [
          {
            title: '操作',
            render: (_: unknown, row: {account_id: string; email: string; role: string}) =>
              row.role === 'owner' ? (
                <Tag>owner 须经转让变更</Tag>
              ) : (
                <Space>
                  <Button
                    size="small"
                    onClick={() => setRoleTarget({accountId: row.account_id, email: row.email, role: row.role})}
                  >
                    变更角色
                  </Button>
                  <Popconfirm
                    title={`移除成员 ${row.email}？`}
                    description="在途任务将先完成结算；成员关系即时失效，个人账号与数据不受影响。"
                    okText="移除"
                    okButtonProps={{danger: true}}
                    onConfirm={() =>
                      runOp(async () => {
                        await removeMember(orgId, row.account_id);
                        message.success('已移除（席位即时释放）');
                        queryClient.invalidateQueries({queryKey: ['org-members', orgId]});
                      })
                    }
                  >
                    <Button size="small" danger>
                      移除
                    </Button>
                  </Popconfirm>
                </Space>
              ),
          },
        ]
      : []),
  ];
  return (
    <>
      {!manager && (
        <Alert
          type="info"
          title="成员管理操作需要组织 owner/admin 权限（当前为目录只读）"
          style={{marginBottom: token.marginSM}}
        />
      )}
      <DataTable
        rowKey="account_id"
        loading={members.isLoading}
        columns={columns}
        dataSource={members.data?.members ?? []}
      />
      <RoleChangeModal
        open={!!roleTarget}
        target={roleTarget}
        onClose={() => setRoleTarget(null)}
        onConfirm={next => {
          if (!roleTarget) {
            return;
          }
          runOp(async () => {
            await changeMemberRole(orgId, roleTarget.accountId, next);
            message.success('角色已变更（下一请求即按新权限校验）');
            setRoleTarget(null);
            queryClient.invalidateQueries({queryKey: ['org-members', orgId]});
          });
        }}
      />
    </>
  );
}

function InvitationsTab({orgId, role}: {orgId: string; role: string}) {
  const {message} = App.useApp();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const invitations = useQuery({
    queryKey: ['org-invitations', orgId],
    queryFn: () => fetchInvitations(orgId),
  });
  const [report, setReport] = useState<CsvReport | null>(null);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'member'>('member');
  const {token} = theme.useToken();
  const manager = role === 'owner' || role === 'admin';
  if (!manager) {
    return <Alert type="info" title="邀请管理需要组织 owner/admin 权限" />;
  }
  // 单邀发送＝按钮与回车共用一入口（F-19：Select tags 回车/失焦后按钮永久禁用——回 Input）
  const sendInvite = () => {
    if (!email.includes('@')) {
      return;
    }
    runOp(async () => {
      await createInvitation(orgId, email.trim().toLowerCase(), inviteRole);
      message.success('邀请已发送（72 小时有效）');
      setEmail('');
      queryClient.invalidateQueries({queryKey: ['org-invitations', orgId]});
    });
  };
  const downloadTemplate = () => {
    const blob = new Blob(['mail,role\nmember@example.com,member\nadmin@example.com,admin\n'], {
      type: 'text/csv',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'invite-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  };
  // 失败清单 CSV 转义（RFC 4180）：字段含逗号/引号/换行时加引号包裹，内部双引号翻倍
  const csvCell = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const downloadFailures = (failures: CsvReport['failed']) => {
    const csv = ['mail,reason', ...failures.map(f => `${csvCell(f.email)},${csvCell(f.reason)}`)].join('\n');
    const blob = new Blob([csv], {type: 'text/csv'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'invite-failures.csv';
    a.click();
    URL.revokeObjectURL(url);
  };
  const columns: ColumnsType<{
    id: string;
    invited_email: string;
    role: string;
    status: string;
    expires_at: string;
  }> = [
    {title: '被邀邮箱', dataIndex: 'invited_email'},
    {title: '角色', dataIndex: 'role', render: v => <Tag>{v}</Tag>},
    {title: '状态', dataIndex: 'status', render: v => <StatusTag status={v} />},
    {title: '过期时间', dataIndex: 'expires_at'},
    {
      title: '操作',
      render: (_: unknown, row: {id: string; status: string}) =>
        row.status === 'pending' ? (
          <Space>
            <Button
              size="small"
              onClick={() =>
                runOp(async () => {
                  await resendInvitation(orgId, row.id);
                  message.success('已重发（重置 72 小时有效期；无次数限制）');
                  queryClient.invalidateQueries({queryKey: ['org-invitations', orgId]});
                })
              }
            >
              重发
            </Button>
            <Popconfirm
              title="撤销该邀请？"
              onConfirm={() =>
                runOp(async () => {
                  await revokeInvitation(row.id);
                  message.success('已撤销（立即失效，记录保留）');
                  queryClient.invalidateQueries({queryKey: ['org-invitations', orgId]});
                })
              }
            >
              <Button size="small" danger>
                撤销
              </Button>
            </Popconfirm>
          </Space>
        ) : (
          <Tag>已终态</Tag>
        ),
    },
  ];
  return (
    <Space orientation="vertical" style={{width: '100%'}} size="middle">
      <Space wrap>
        <Input
          allowClear
          placeholder="被邀邮箱（回车发送）"
          style={{minWidth: CONTROLS.inputLg}}
          value={email}
          onChange={e => setEmail(e.target.value)}
          onPressEnter={sendInvite}
        />
        <Select
          value={inviteRole}
          onChange={v => setInviteRole(v as 'admin' | 'member')}
          options={[
            {value: 'member', label: 'member'},
            {value: 'admin', label: 'admin'},
          ]}
          style={{minWidth: CONTROLS.cell}}
        />
        <Button type="primary" disabled={!email.includes('@')} onClick={sendInvite}>
          发送邀请
        </Button>
        <Upload
          accept=".csv"
          maxCount={1}
          showUploadList={false}
          customRequest={({file}) => {
            runOp(async () => {
              const result = await importInvitationsCsv(orgId, file as File);
              setReport(result);
              message.success(
                `导入完成：成功 ${result.created.length}、复用 ${result.reused.length}、已是成员 ${
                  result.already_member.length
                }、失败 ${result.failed.length}`,
              );
              queryClient.invalidateQueries({queryKey: ['org-invitations', orgId]});
            });
          }}
        >
          <Button>CSV 批量邀请</Button>
        </Upload>
        <Button onClick={downloadTemplate}>下载模板</Button>
      </Space>
      {report && report.failed.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={`失败 ${report.failed.length} 行（不静默丢弃；成功部分已保留）`}
          action={
            <Button size="small" onClick={() => downloadFailures(report.failed)}>
              下载失败清单
            </Button>
          }
          description={
            <ul style={{margin: 0, paddingLeft: token.margin}}>
              {report.failed.map(f => (
                <li key={f.line}>
                  {f.email} — {f.reason}
                </li>
              ))}
            </ul>
          }
        />
      )}
      <DataTable
        rowKey="id"
        loading={invitations.isLoading}
        columns={columns}
        dataSource={invitations.data?.invitations ?? []}
      />
    </Space>
  );
}

export default function MembersPage() {
  const me = useMyOrganization();
  const org = me.data;
  const orgId = org?.organization?.id;
  const role = org?.role ?? 'member';
  return (
    <>
      <PageHeader title="成员与邀请" description="成员目录、角色与邀请生命周期管理" />
      {!orgId && <Alert type="info" title="尚未加入组织" />}
      {orgId && (
        <Tabs
          items={[
            {key: 'members', label: '成员管理', children: <MembersTab orgId={orgId} role={role} />},
            {
              key: 'invitations',
              label: '邀请管理',
              children: <InvitationsTab orgId={orgId} role={role} />,
            },
          ]}
        />
      )}
    </>
  );
}
