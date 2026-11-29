// 额度管理（console-ui §5.2 成员与额度组；US-ENT-08）：进度/变更（二次确认＋影响面）/
// 申请记录提示；硬上限、无可放宽开关；变更下一轮生效说明。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, InputNumber, Modal, Progress, Space, Tag} from 'antd';
import type {ColumnsType} from 'antd/es/table';
import {useState} from 'react';
import {fetchQuotas, requestQuotaIncrease, setMemberQuota} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import DataTable, {numericCell} from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import {useMyOrganization} from '../workspace/WorkspacePage';

export default function QuotaPage() {
  const {message} = App.useApp();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const me = useMyOrganization();
  const org = me.data;
  const orgId = org?.organization?.id;
  const role = org?.role ?? 'member';
  const [editing, setEditing] = useState<{accountId: string; email: string; current: string} | null>(
    null,
  );
  const [nextQuota, setNextQuota] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const quotas = useQuery({
    queryKey: ['org-quotas', orgId],
    queryFn: () => fetchQuotas(orgId!),
    enabled: !!orgId,
  });
  const manager = role === 'owner' || role === 'admin';
  const columns: ColumnsType<{
    account_id: string;
    email: string;
    quota_credits: string;
    used_credits: string;
    remaining_credits: string;
  }> = [
    {title: '成员', dataIndex: 'email'},
    {title: '已用/额度', align: 'right', onCell: numericCell, render: (_, row) => `${row.used_credits} / ${row.quota_credits}`},
    {
      title: '余量水位',
      render: (_, row) => {
        const percent = Number(row.quota_credits)
          ? Math.round((Number(row.used_credits) / Number(row.quota_credits)) * 100)
          : 0;
        return <Progress percent={percent} status={percent >= 100 ? 'exception' : 'normal'} />;
      },
    },
    ...(manager
      ? [
          {
            title: '操作',
            render: (_: unknown, row: {account_id: string; email: string; quota_credits: string}) => (
              <Button
                size="small"
                onClick={() => {
                  setEditing({accountId: row.account_id, email: row.email, current: row.quota_credits});
                  setNextQuota(Number(row.quota_credits));
                }}
              >
                变更额度
              </Button>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title="额度管理"
        description="成员月度额度（UTC 月）为硬上限，无可放宽开关；变更保存后下一轮生效"
      />
      {!orgId && <Alert type="info" title="尚未加入组织" />}
      {orgId && !manager && (
        <Space orientation="vertical" style={{width: '100%'}}>
          <Alert
            type="info"
            title="额度配置需要组织 owner/admin 权限；成员可发起额度申请（邮件通知全部管理员）"
          />
          <Button
            onClick={() =>
              runOp(async () => {
                await requestQuotaIncrease(orgId, '控制台发起：申请调整月度额度');
                message.success('申请已提交（已邮件通知全部 owner/admin）');
              })
            }
          >
            申请调整额度
          </Button>
        </Space>
      )}
      {orgId && manager && (
        <DataTable
          rowKey="account_id"
          loading={quotas.isLoading}
          columns={columns}
          dataSource={quotas.data?.members ?? []}
        />
      )}
      <Modal
        open={!!editing}
        title={editing ? `变更 ${editing.email} 的月度额度` : ''}
        onCancel={() => {
          setEditing(null);
          setConfirming(false);
        }}
        onOk={() => {
          if (!editing || nextQuota === null) {
            return;
          }
          // 危险变更二次确认走受控 Modal（console-ui §6：禁静态 Modal.confirm，须吃主题 context）
          setConfirming(true);
        }}
      >
        <Space orientation="vertical">
          <Tag>当前额度：{editing?.current}</Tag>
          <InputNumber min={0} value={nextQuota} onChange={v => setNextQuota(v)} />
        </Space>
      </Modal>
      <Modal
        open={confirming}
        title={`确认将额度变更为 ${nextQuota ?? ''}？`}
        okText="确认变更"
        okButtonProps={{danger: true}}
        onCancel={() => setConfirming(false)}
        onOk={() => {
          if (!orgId || !editing || nextQuota === null) {
            return;
          }
          runOp(async () => {
            await setMemberQuota(orgId, editing.accountId, String(nextQuota));
            message.success('已保存（下一轮生效）');
            setEditing(null);
            setConfirming(false);
            queryClient.invalidateQueries({queryKey: ['org-quotas', orgId]});
          });
        }}
      >
        额度为硬上限；新配置下一轮生效。降低不得低于本期已用。
      </Modal>
    </>
  );
}
