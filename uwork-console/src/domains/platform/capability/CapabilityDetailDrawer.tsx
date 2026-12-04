import {Button, Descriptions, Flex, Space, Table, Tag, Tooltip, Typography, theme} from 'antd';
import {useState} from 'react';
import {useNavigate} from 'react-router';
import type {Capability} from '@/api/catalog';
import CapabilityIcon from '@/components/CapabilityIcon';
import DetailDrawer from '@/components/DetailDrawer';
import StatusTag from '@/components/StatusTag';
import {
  CapabilityActions,
  CapabilityDeleteAction,
  VersionActions,
} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';
import {skillEditorPath} from './CapabilityCreateChooser';
import ConnectorEditModal from './ConnectorEditModal';
import EditInfoModal from './EditInfoModal';

/** 来源中文名（§3.17；manual=手动创建，其余为第三方来源）。 */
const SOURCE_LABELS: Record<string, string> = {
  manual: '手动创建',
  skillhub: 'SkillHub',
  modelscope: '魔搭',
  mcp: '手动 MCP',
  openapi: 'OpenAPI',
};

export default function CapabilityDetailDrawer({
  capability,
  open,
  onClose,
  onChanged,
  onUpload,
}: {
  capability: Capability | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onUpload: (capability: Capability) => void;
}) {
  const {token} = theme.useToken();
  const navigate = useNavigate();
  // 编辑信息弹窗（三类共用；hooks 须在 capability 判空前调用，保持顺序稳定）
  const [editOpen, setEditOpen] = useState(false);
  // 连接器「编辑连接」弹窗（与卡片同口径，T0-1）
  const [connectorEditOpen, setConnectorEditOpen] = useState(false);
  if (!capability) return null;
  const meta = capabilityMeta(capability.kind);
  const sourceType = capability.source_type ?? 'manual';
  return (
    <DetailDrawer
      open={open}
      title={(
        <Flex align="center" gap={token.marginSM}>
          <CapabilityIcon
            iconKey={capability.icon_key ?? null}
            versionIconKey={capability.versions?.[0]?.capability_json?.icon_key ?? null}
            sourceType={capability.source_type}
            kind={capability.kind}
            size={28}
          />
          <span>{`${meta.label}详情 · ${capability.display_name}`}</span>
        </Flex>
      )}
      onClose={onClose}
      width={720}
      footer={
        <Space>
          <Button onClick={() => onUpload(capability)}>上传新版本</Button>
          {capability.kind === 'skill' && (
            capability.status === 'retired' ? (
              <Tooltip title="该技能已下架，不能编辑或发布草稿">
                <span>
                  <Button disabled>编辑</Button>
                </span>
              </Tooltip>
            ) : (
              <Button onClick={() => navigate(skillEditorPath(capability.capability_id))}>
                编辑
              </Button>
            )
          )}
          {capability.kind === 'connector' && (
            <Button onClick={() => setConnectorEditOpen(true)}>编辑连接</Button>
          )}
          <Button onClick={() => setEditOpen(true)}>编辑信息</Button>
          <CapabilityActions capability={capability} onChanged={onChanged} />
          {capability.status !== 'published' ? (
            <CapabilityDeleteAction capability={capability} onChanged={onChanged} />
          ) : null}
        </Space>
      }>
      <EditInfoModal
        capability={capability}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={onChanged}
      />
      {capability.kind === 'connector' && connectorEditOpen && (
        <ConnectorEditModal
          capability={capability}
          open={connectorEditOpen}
          onClose={() => setConnectorEditOpen(false)}
          onChanged={onChanged}
        />
      )}
      <Descriptions column={2} size="small" items={[
        {key: 'name', label: '名称', children: capability.display_name},
        {key: 'kind', label: '类型', children: meta.label},
        {key: 'publisher', label: '发布者', children: capability.publisher},
        {key: 'status', label: '状态', children: <StatusTag status={capability.status} />},
        {key: 'summary', label: '摘要', children: capability.summary ?? '—', span: 2},
        {
          key: 'source',
          label: '来源',
          children: (
            <Space size={4} wrap>
              <Tag color={sourceType === 'manual' ? 'default' : 'blue'}>
                {SOURCE_LABELS[sourceType] ?? sourceType}
              </Tag>
              {capability.source_external_id && (
                <Typography.Text code style={{fontSize: token.fontSizeSM}}>
                  {capability.source_external_id}
                </Typography.Text>
              )}
              {capability.source_license && (
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  许可：{capability.source_license}
                </Typography.Text>
              )}
              {capability.upstream_version && (
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  上游版本：{capability.upstream_version}
                </Typography.Text>
              )}
            </Space>
          ),
          span: 2,
        },
        {key: 'id', label: '能力 ID', children: <Typography.Text code>{capability.capability_id}</Typography.Text>, span: 2},
      ]} />
      <Typography.Title level={2} style={{marginTop: 24}}>版本历史</Typography.Title>
      <Table
        rowKey="version"
        size="small"
        pagination={false}
        dataSource={capability.versions ?? []}
        locale={{emptyText: '尚未上传版本'}}
        columns={[
          {title: '版本', dataIndex: 'version', key: 'version'},
          {title: '状态', dataIndex: 'status', key: 'status', render: (value: string) => <StatusTag status={value} />},
          {
            title: 'sha256',
            dataIndex: 'archive_sha256',
            key: 'sha256',
            render: (value: string) => <Typography.Text code>{value?.slice(0, 16)}…</Typography.Text>,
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
            render: (_, version) => <VersionActions capability={capability} version={version} onChanged={onChanged} />,
          },
        ]}
      />
    </DetailDrawer>
  );
}
