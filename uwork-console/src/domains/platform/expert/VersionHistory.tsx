// 版本历史与 diff（US-PLT-04 界面）：版本经已登记详情 GET 读取（列表保持摘要职责，§4.9）
// ＋任选两版本的字段级 diff＋发布确认（人设下发影响说明）。

import {CONTROLS} from '@/theme/controls';
import {useQuery} from '@tanstack/react-query';
import {App, Card, Select, Space, Spin, Table} from 'antd';
import {useState} from 'react';
import {Expert, ExpertVersion, getExpert, publishVersion} from '@/api/expert';
import DetailDrawer from '@/components/DetailDrawer';
import ConfirmChange from '@/components/ConfirmChange';
import StatusTag from '@/components/StatusTag';

export default function VersionHistory({
  expert,
  open,
  onClose,
  onChanged,
}: {
  expert: Expert | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  // 详情读取（完整定义含人设正文＋版本历史）：目标 ID 来自选中记录
  const detail = useQuery({
    queryKey: ['expert', expert?.expert_id],
    queryFn: () => getExpert(expert!.expert_id),
    enabled: open && expert !== null,
  });
  const versions = detail.data?.versions ?? [];
  const [baseId, setBaseId] = useState<number | null>(null);
  const [targetId, setTargetId] = useState<number | null>(null);
  const [publishing, setPublishing] = useState<ExpertVersion | null>(null);

  const base = versions.find(v => v.definition_version === baseId);
  const target = versions.find(v => v.definition_version === targetId);

  const doPublish = async () => {
    if (!publishing) {
      return;
    }
    await publishVersion(expert!.expert_id, publishing.definition_version);
    message.success(`definition_version ${publishing.definition_version} 已发布`);
    setPublishing(null);
    await detail.refetch();
    onChanged();
  };

  return (
    <DetailDrawer open={open} title={`版本历史 · ${expert?.display_name ?? ''}`} onClose={onClose} width={640}>
      {detail.isLoading ? (
        <Spin />
      ) : (
        <>
          <Table<ExpertVersion>
            rowKey="definition_version"
            size="small"
            dataSource={versions}
            pagination={false}
            columns={[
              {title: 'definition_version', dataIndex: 'definition_version', key: 'v'},
              {
                title: '状态',
                dataIndex: 'status',
                key: 'status',
                render: (value: string) => (
                  <StatusTag status={value} />
                ),
              },
              {
                title: 'definition_hash',
                dataIndex: 'definition_hash',
                key: 'hash',
                render: (value: string) => <code>{value?.slice(0, 16)}…</code>,
              },
              {
                title: '发布时间',
                dataIndex: 'published_at',
                key: 'published_at',
                render: (value?: string | null) => value ?? '—',
              },
              {
                title: '操作',
                key: 'actions',
                render: (_, version) =>
                  version.status === 'draft' ? (
                    <a onClick={() => setPublishing(version)}>发布</a>
                  ) : (
                    <span>—</span>
                  ),
              },
            ]}
          />
          <Space style={{marginTop: 'var(--ant-margin)'}}>
            <Select
              placeholder="对比基准版本"
              style={{width: CONTROLS.fieldSm}}
              value={baseId}
              onChange={setBaseId}
              options={versions.map(v => ({value: v.definition_version, label: `v${v.definition_version}`}))}
            />
            <span>→</span>
            <Select
              placeholder="对比目标版本"
              style={{width: CONTROLS.fieldSm}}
              value={targetId}
              onChange={setTargetId}
              options={versions.map(v => ({value: v.definition_version, label: `v${v.definition_version}`}))}
            />
          </Space>
          {base && target && (
            <Table
              style={{marginTop: 'var(--ant-margin-sm)'}}
              size="small"
              rowKey="field"
              pagination={false}
              dataSource={diffRows(base, target)}
              columns={[
                {title: '字段', dataIndex: 'field', key: 'field'},
                {title: '旧值（截断）', dataIndex: 'before', key: 'before'},
                {title: '新值（截断）', dataIndex: 'after', key: 'after'},
              ]}
            />
          )}
        </>
      )}
      <ConfirmChange
        open={publishing !== null}
        title={`发布 definition_version ${publishing?.definition_version ?? ''}`}
        diffRows={[
          {field: '版本状态', before: 'draft', after: 'published'},
          {
            field: 'definition_hash',
            before: publishing?.definition_hash?.slice(0, 16),
            after: publishing?.definition_hash?.slice(0, 16),
          },
        ]}
        impact={[
          '发布后客户端经市场列表/schema/detail/bindings/version-check 五接口同步',
          '人设仅经鉴权 detail 接口内存态下发（no-store，不落本地磁盘）',
          '同 definition_version 不可重复发布（版本不可变）',
        ]}
        onConfirm={doPublish}
        onCancel={() => setPublishing(null)}
      />
    </DetailDrawer>
  );
}

function diffRows(base: ExpertVersion, target: ExpertVersion) {
  const fields: Array<[string, unknown, unknown]> = [
    ['persona', base.persona, target.persona],
    ['bindings', base.bindings, target.bindings],
    ['permissions', base.permissions, target.permissions],
    ['authorization_requirements', base.authorization_requirements, target.authorization_requirements],
    ['team_config', base.team_config, target.team_config],
  ];
  return fields
    .filter(([, before, after]) => JSON.stringify(before) !== JSON.stringify(after))
    .map(([field, before, after]) => ({
      field,
      before: truncate(before),
      after: truncate(after),
    }));
}

function truncate(value: unknown): string {
  const text = value == null ? '—' : JSON.stringify(value);
  return text.length > 80 ? text.slice(0, 80) + '…' : text;
}
