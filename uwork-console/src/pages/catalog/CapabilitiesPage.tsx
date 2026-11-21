// 制品目录管理页（US-PLT-02/03 界面）：创建/列表/筛选/详情（版本表＋发布记录）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Button, Card, Form, Input, Modal, Select, Space, Table, Tag, message} from 'antd';
import {useState} from 'react';
import {
  Capability,
  CapabilityVersion,
  createCapability,
  listCapabilities,
} from '../../api/catalog';
import {CapabilityActions, VersionActions} from './VersionActions';
import VersionUploadWizard from './VersionUploadWizard';

const STATUS_TAG: Record<string, {color: string; label: string}> = {
  draft: {color: 'default', label: '草稿'},
  published: {color: 'green', label: '已发布'},
  retired: {color: 'red', label: '已退役/下架'},
};

export default function CapabilitiesPage() {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ['capabilities', kind ?? '', status ?? ''],
    queryFn: () => listCapabilities(kind, status),
  });

  const refresh = () => list.refetch();

  const submitCreate = async (values: {
    kind: string;
    publisher: string;
    display_name: string;
    summary?: string;
  }) => {
    setBusy(true);
    try {
      await createCapability(values);
      message.success('能力草稿已创建（上传制品版本后可发布）');
      setCreating(false);
      await queryClient.invalidateQueries({queryKey: ['capabilities']});
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="制品管理"
      extra={
        <Space>
          <Select
            allowClear
            placeholder="类型"
            style={{width: 120}}
            value={kind}
            onChange={value => setKind(value)}
            options={[
              {value: 'skill', label: '技能'},
              {value: 'connector', label: '连接器'},
              {value: 'plugin', label: '插件'},
            ]}
          />
          <Select
            allowClear
            placeholder="状态"
            style={{width: 120}}
            value={status}
            onChange={value => setStatus(value)}
            options={[
              {value: 'draft', label: '草稿'},
              {value: 'published', label: '已发布'},
              {value: 'retired', label: '已退役/下架'},
            ]}
          />
          <Button type="primary" onClick={() => setCreating(true)}>
            新建能力
          </Button>
        </Space>
      }>
      <Table<Capability>
        rowKey="capability_id"
        loading={list.isLoading}
        dataSource={list.data?.items ?? []}
        pagination={{pageSize: 20, total: list.data?.total ?? 0}}
        columns={[
          {title: '名称', dataIndex: 'display_name', key: 'display_name'},
          {
            title: '类型',
            dataIndex: 'kind',
            key: 'kind',
            render: (value: string) =>
              ({skill: '技能', connector: '连接器', plugin: '插件'})[value] ?? value,
          },
          {title: '发布者', dataIndex: 'publisher', key: 'publisher'},
          {
            title: '状态',
            dataIndex: 'status',
            key: 'status',
            render: (value: string) => (
              <Tag color={STATUS_TAG[value]?.color}>{STATUS_TAG[value]?.label ?? value}</Tag>
            ),
          },
          {
            title: '操作',
            key: 'actions',
            render: (_, capability) => (
              <Space>
                <CapabilityActions capability={capability} onChanged={refresh} />
                <Button size="small" onClick={() => setUploadFor(capability.capability_id)}>
                  上传新版本
                </Button>
              </Space>
            ),
          },
        ]}
        expandable={{
          expandedRowRender: capability => (
            <Table<CapabilityVersion>
              rowKey="version"
              size="small"
              dataSource={capability.versions ?? []}
              pagination={false}
              columns={[
                {title: '版本', dataIndex: 'version', key: 'version'},
                {
                  title: '状态',
                  dataIndex: 'status',
                  key: 'status',
                  render: (value: string) => (
                    <Tag color={STATUS_TAG[value]?.color}>{STATUS_TAG[value]?.label ?? value}</Tag>
                  ),
                },
                {
                  title: 'sha256（发布记录）',
                  dataIndex: 'archive_sha256',
                  key: 'archive_sha256',
                  render: (value: string) => <code>{value?.slice(0, 16)}…</code>,
                },
                {
                  title: '发布时间',
                  dataIndex: 'published_at',
                  key: 'published_at',
                  render: (value?: string | null) => value ?? '—',
                },
                {
                  title: '版本操作',
                  key: 'version-actions',
                  render: (_, version) => (
                    <VersionActions
                      capability={capability}
                      version={version}
                      onChanged={refresh}
                    />
                  ),
                },
              ]}
            />
          ),
        }}
      />
      <VersionUploadWizard
        open={uploadFor !== null}
        capabilityId={uploadFor}
        onCancel={() => setUploadFor(null)}
        onDone={() => {
          setUploadFor(null);
          refresh();
        }}
      />
      <Modal
        open={creating}
        title="新建能力（草稿）"
        footer={null}
        onCancel={() => setCreating(false)}>
        <Form layout="vertical" onFinish={submitCreate} disabled={busy}>
          <Form.Item name="kind" label="类型" initialValue="skill" rules={[{required: true}]}>
            <Select
              options={[
                {value: 'skill', label: '技能'},
                {value: 'connector', label: '连接器'},
                {value: 'plugin', label: '插件'},
              ]}
            />
          </Form.Item>
          <Form.Item name="display_name" label="名称" rules={[{required: true, message: '请输入名称'}]}>
            <Input />
          </Form.Item>
          <Form.Item name="publisher" label="发布者" rules={[{required: true, message: '请输入发布者'}]}>
            <Input />
          </Form.Item>
          <Form.Item name="summary" label="摘要">
            <Input.TextArea rows={2} />
          </Form.Item>
          <Button type="primary" htmlType="submit" disabled={busy}>
            创建
          </Button>
        </Form>
      </Modal>
    </Card>
  );
}
