import {Button, Descriptions, Space, Table, Typography} from 'antd';
import type {Capability} from '@/api/catalog';
import DetailDrawer from '@/components/DetailDrawer';
import StatusTag from '@/components/StatusTag';
import {CapabilityActions, VersionActions} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';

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
  if (!capability) return null;
  const meta = capabilityMeta(capability.kind);
  return (
    <DetailDrawer
      open={open}
      title={`${meta.label}详情 · ${capability.display_name}`}
      onClose={onClose}
      width={720}
      footer={
        <Space>
          <Button onClick={() => onUpload(capability)}>上传新版本</Button>
          <CapabilityActions capability={capability} onChanged={onChanged} />
        </Space>
      }>
      <Descriptions column={2} size="small" items={[
        {key: 'name', label: '名称', children: capability.display_name},
        {key: 'kind', label: '类型', children: meta.label},
        {key: 'publisher', label: '发布者', children: capability.publisher},
        {key: 'status', label: '状态', children: <StatusTag status={capability.status} />},
        {key: 'summary', label: '摘要', children: capability.summary ?? '—', span: 2},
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
