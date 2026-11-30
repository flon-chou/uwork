// 运营账号管理（console-ui.md §7.2 管理列表；US-PLT-18）：邮箱前缀检索＋列表（邮箱/姓名/状态/
// 平台角色/创建时间）＋行操作授权/回收/停用/恢复。变更一律经 ConfirmChange 二次确认（影响面＋
// 前后值），负例错误码由其按 RFC 9457 detail＋code 透传展示；成功反馈说明生效时机。
// 账号只能经注册产生（D-04）：本页只对已注册账号授权，不建号。

import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Input, Space, Typography, theme} from 'antd';
import type {ColumnsType} from 'antd/es/table';
import {useState} from 'react';
import type {AdminAccountRow} from '@/api/accounts';
import {
  disableAccount,
  grantPlatformRole,
  listAdminAccounts,
  restoreAccount,
  revokePlatformRole,
} from '@/api/accounts';
import {ApiRequestError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import type {DiffRow} from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';

type ActionKind = 'grant' | 'revoke' | 'disable' | 'restore';

interface PendingAction {
  kind: ActionKind;
  row: AdminAccountRow;
}

/** 各动作的二次确认文案与成功反馈（成功反馈须说明生效时机，console-ui.md §1/§8）。 */
const ACTION_TEXT: Record<ActionKind, {title: string; confirmText: string; done: string; impact: string[]}> = {
  grant: {
    title: '授权为平台运营',
    confirmText: '确认授权',
    done: '已授权（即时生效：该账号经运营入口登录即可进入管理端）',
    impact: ['该账号可经运营入口登录并访问管理端', '操作写入审计（操作人／对象／前后值）'],
  },
  revoke: {
    title: '回收平台运营角色',
    confirmText: '确认回收',
    done: '已回收（即时生效：该账号的管理端访问已被拒绝）',
    impact: [
      '该账号的管理端访问即时失效（已登录会话下次请求即被拒绝）',
      '不影响其普通账号与组织成员身份',
      '不能回收自身角色；平台须保留至少一名在任运营账号',
    ],
  },
  disable: {
    title: '停用账号',
    confirmText: '确认停用',
    done: '已停用（即时生效：该账号全端登录失效，已有会话已撤销）',
    impact: [
      '该账号全端登录与令牌刷新被拒，已有会话即时撤销',
      '恢复后须重新登录（旧会话不复活）',
      '最后一名在任运营账号不能停用',
    ],
  },
  restore: {
    title: '恢复账号',
    confirmText: '确认恢复',
    done: '已恢复（即时生效：该账号可重新登录，旧会话不复活）',
    impact: ['该账号可重新登录；恢复前的旧会话不复活', '平台角色保持不变'],
  },
};

/** 账号状态文案（StatusTag 注册表用语基础上按账号语境取「正常」）。 */
const STATUS_LABELS: Record<string, string> = {
  active: '正常',
  locked: '已锁定',
  disabled: '已停用',
};

const ROLE_LABELS: Record<string, string> = {
  operator: '平台运营',
  none: '普通账号',
};

/** ISO 时间 → 本地可读文本（无效值原样回显）。 */
function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}

function diffOf(action: PendingAction): DiffRow[] {
  const {kind, row} = action;
  if (kind === 'grant' || kind === 'revoke') {
    return [
      {
        field: '平台角色',
        before: ROLE_LABELS[row.platform_role] ?? row.platform_role,
        after: kind === 'grant' ? ROLE_LABELS.operator : ROLE_LABELS.none,
      },
    ];
  }
  return [
    {
      field: '账号状态',
      before: STATUS_LABELS[row.status] ?? row.status,
      after: kind === 'disable' ? STATUS_LABELS.disabled : STATUS_LABELS.active,
    },
  ];
}

const EXECUTE: Record<ActionKind, (accountId: string) => Promise<unknown>> = {
  grant: grantPlatformRole,
  revoke: revokePlatformRole,
  disable: disableAccount,
  restore: restoreAccount,
};

export default function AccountsPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [keyword, setKeyword] = useState(''); // 输入框当前值
  const [query, setQuery] = useState(''); // 已提交的检索前缀
  const [pending, setPending] = useState<PendingAction | null>(null);
  const accounts = useQuery({
    queryKey: ['admin-accounts', query],
    queryFn: () => listAdminAccounts(query),
  });

  const run = async () => {
    if (!pending) {
      return;
    }
    await EXECUTE[pending.kind](pending.row.id);
    message.success(ACTION_TEXT[pending.kind].done);
    setPending(null);
    queryClient.invalidateQueries({queryKey: ['admin-accounts']});
  };

  const columns: ColumnsType<AdminAccountRow> = [
    {title: '邮箱', dataIndex: 'primary_email', key: 'email', width: 260, ellipsis: true},
    {title: '姓名', dataIndex: 'display_name', key: 'display_name', width: 120, ellipsis: true},
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 110,
      render: (value: string) => <StatusTag status={value} label={STATUS_LABELS[value] ?? value} />,
    },
    {
      title: '平台角色',
      dataIndex: 'platform_role',
      key: 'platform_role',
      width: 120,
      render: (value: string) =>
        value === 'operator' ? (
          <StatusTag status="published" label={ROLE_LABELS.operator} />
        ) : (
          <Typography.Text type="secondary">{ROLE_LABELS.none}</Typography.Text>
        ),
    },
    {
      title: '创建时间',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 160,
      render: (value: string) => formatDateTime(value),
    },
    {
      title: '操作',
      key: 'actions',
      width: 200,
      fixed: 'right',
      render: (_: unknown, row) => {
        const isOperator = row.platform_role === 'operator';
        const isDisabled = row.status === 'disabled';
        return (
          // 行操作默认 32px 热区（O15）；二次确认由 ConfirmChange 承担
          <Space size={8}>
            <Button
              danger={isOperator}
              onClick={() => setPending({kind: isOperator ? 'revoke' : 'grant', row})}>
              {isOperator ? '回收角色' : '授权为运营'}
            </Button>
            <Button
              danger={!isDisabled}
              onClick={() => setPending({kind: isDisabled ? 'restore' : 'disable', row})}>
              {isDisabled ? '恢复' : '停用'}
            </Button>
          </Space>
        );
      },
    },
  ];

  const text = pending ? ACTION_TEXT[pending.kind] : null;

  return (
    <Space orientation="vertical" size={token.margin} style={{width: '100%'}}>
      <PageHeader
        title="运营账号管理"
        description="对已注册账号授予／回收平台运营角色、停用／恢复；账号经注册产生，不在此建号。"
      />
      <Card>
        <Input.Search
          placeholder="按邮箱前缀检索"
          allowClear
          enterButton="检索"
          style={{maxWidth: CONTROLS.wizardColumn, marginBottom: token.marginSM}}
          value={keyword}
          onChange={e => {
            setKeyword(e.target.value);
            if (e.target.value === '') {
              setQuery('');
            }
          }}
          onSearch={value => setQuery(value.trim())}
        />
        {/* UI-9：加载失败不静默，也不误显为空态——失败时只呈现错误与重试入口，不渲染表格空态 */}
        {accounts.isError ? (
          <Alert
            type="error"
            showIcon
            title="账号列表加载失败"
            description={
              accounts.error instanceof ApiRequestError
                ? accounts.error.problem.detail ?? `HTTP ${accounts.error.problem.status}`
                : '请稍后重试'
            }
            action={
              <Button size="small" onClick={() => accounts.refetch()}>
                重试
              </Button>
            }
          />
        ) : (
          <DataTable<AdminAccountRow>
            rowKey="id"
            loading={accounts.isLoading}
            columns={columns}
            dataSource={accounts.data?.items ?? []}
            emptyText="暂无匹配账号"
            scroll={{x: 970}}
          />
        )}
      </Card>
      <ConfirmChange
        open={pending !== null}
        title={text?.title ?? ''}
        confirmText={text?.confirmText}
        diffRows={pending ? diffOf(pending) : undefined}
        impact={text?.impact}
        onConfirm={run}
        onCancel={() => setPending(null)}
      />
    </Space>
  );
}
