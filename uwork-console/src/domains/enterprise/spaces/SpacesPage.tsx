// 组织空间（console-ui §5.2 治理组；US-ENT-01 云端半边）：列表（含归档墓碑）/创建/改名/归档；
// 创建与写操作=owner/admin；成员可见目录。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Input, Modal, Popconfirm, Space, Tag} from 'antd';
import type {ColumnsType} from 'antd/es/table';
import {useState} from 'react';
import {createSpace, fetchSpaces, updateSpace} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import DataTable, {numericCell} from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {useMyOrganization} from '../workspace/WorkspacePage';

export default function SpacesPage() {
  const {message} = App.useApp();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const me = useMyOrganization();
  const org = me.data;
  const orgId = org?.organization?.id;
  const manager = org?.role === 'owner' || org?.role === 'admin';
  const spaces = useQuery({
    queryKey: ['org-spaces', orgId],
    queryFn: () => fetchSpaces(orgId!),
    enabled: !!orgId,
  });
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<{id: string; name: string} | null>(null);
  const columns: ColumnsType<{id: string; name: string; status: string; version: number; updated_at: string}> = [
    {title: '空间', dataIndex: 'name'},
    {title: '状态', dataIndex: 'status', render: v => <StatusTag status={v} />},
    {title: '版本', dataIndex: 'version', align: 'right', onCell: numericCell},
    {title: '更新时间', dataIndex: 'updated_at'},
    ...(manager
      ? [
          {
            title: '操作',
            render: (_: unknown, row: {id: string; name: string; status: string}) =>
              row.status === 'active' ? (
                <Space>
                  <Button size="small" onClick={() => setRenaming({id: row.id, name: row.name})}>
                    改名
                  </Button>
                  <Popconfirm
                    title="归档该空间？"
                    description="归档后新预检拒绝；客户端同步后本地归档（不误删数据）。"
                    onConfirm={() =>
                      runOp(async () => {
                        await updateSpace(orgId!, row.id, {archive: true});
                        message.success('已归档（version+1，墓碑下发）');
                        queryClient.invalidateQueries({queryKey: ['org-spaces', orgId]});
                      })
                    }
                  >
                    <Button size="small" danger>
                      归档
                    </Button>
                  </Popconfirm>
                </Space>
              ) : (
                <Tag>已归档</Tag>
              ),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        title="组织空间"
        description="云端空间目录（元数据）；内容共享为预留位不启用"
        actions={
          manager ? <Button type="primary" onClick={() => setCreating(true)}>创建空间</Button> : null
        }
      />
      {!orgId && <Alert type="info" message="尚未加入组织" />}
      {orgId && (
        <DataTable
          rowKey="id"
          loading={spaces.isLoading}
          columns={columns}
          dataSource={spaces.data?.spaces ?? []}
        />
      )}
      <Modal
        open={creating}
        title="创建组织空间"
        onCancel={() => setCreating(false)}
        onOk={() =>
          runOp(async () => {
            await createSpace(orgId!, newName.trim());
            message.success('已创建');
            setCreating(false);
            setNewName('');
            queryClient.invalidateQueries({queryKey: ['org-spaces', orgId]});
          })
        }
      >
        <Input
          placeholder="空间名称（同组织活跃名唯一）"
          value={newName}
          onChange={e => setNewName(e.target.value)}
        />
      </Modal>
      <Modal
        open={!!renaming}
        title="空间改名"
        onCancel={() => setRenaming(null)}
        onOk={() =>
          runOp(async () => {
            await updateSpace(orgId!, renaming!.id, {name: renaming!.name});
            message.success('已改名（version+1）');
            setRenaming(null);
            queryClient.invalidateQueries({queryKey: ['org-spaces', orgId]});
          })
        }
      >
        <Input
          value={renaming?.name ?? ''}
          onChange={e => setRenaming(prev => (prev ? {...prev, name: e.target.value} : prev))}
        />
      </Modal>
    </>
  );
}
