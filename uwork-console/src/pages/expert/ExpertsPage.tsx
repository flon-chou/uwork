// 专家定义管理页（US-PLT-04 界面）：列表/状态/新建/新版本/版本历史。

import {useQuery} from '@tanstack/react-query';
import {Button, Card, Space, Table, Tag, message} from 'antd';
import {useState} from 'react';
import {Expert, listExperts, retireExpert} from '../../api/expert';
import ConfirmChange from '../../components/ConfirmChange';
import DefinitionEditor from './DefinitionEditor';
import VersionHistory from './VersionHistory';

const STATUS_TAG: Record<string, {color: string; label: string}> = {
  draft: {color: 'default', label: '草稿'},
  published: {color: 'green', label: '已发布'},
  retired: {color: 'red', label: '已退役'},
};

export default function ExpertsPage() {
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Expert | null>(null);
  const [historyOf, setHistoryOf] = useState<Expert | null>(null);
  const [retiring, setRetiring] = useState<Expert | null>(null);
  const list = useQuery({queryKey: ['experts'], queryFn: () => listExperts()});
  const refresh = () => list.refetch();

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <Card
        title="专家定义管理"
        extra={
          <Button type="primary" onClick={() => setCreating(true)}>
            新建专家
          </Button>
        }>
        <Table<Expert>
          rowKey="expert_id"
          loading={list.isLoading}
          dataSource={list.data?.items ?? []}
          pagination={{pageSize: 20}}
          columns={[
            {title: '名称', dataIndex: 'display_name', key: 'display_name'},
            {
              title: '类型',
              dataIndex: 'kind',
              key: 'kind',
              render: (value: string) => (value === 'team' ? '专家团' : '专家'),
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
              title: '版本数',
              key: 'versions',
              render: (_, expert) => expert.versions?.length ?? 0,
            },
            {
              title: '操作',
              key: 'actions',
              render: (_, expert) => (
                <Space>
                  <a onClick={() => setEditing(expert)}>新版本</a>
                  <a onClick={() => setHistoryOf(expert)}>版本历史</a>
                  {expert.status !== 'retired' && (
                    <a onClick={() => setRetiring(expert)}>下架</a>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>
      {historyOf && <VersionHistory expert={historyOf} onChanged={refresh} />}
      <DefinitionEditor
        open={creating || editing !== null}
        expert={editing}
        onCancel={() => {
          setCreating(false);
          setEditing(null);
        }}
        onDone={() => {
          setCreating(false);
          setEditing(null);
          refresh();
        }}
      />
      <ConfirmChange
        open={retiring !== null}
        title={`下架专家 ${retiring?.display_name ?? ''}`}
        diffRows={[{field: '状态', before: retiring?.status, after: 'retired'}]}
        impact={[
          '市场列表不可见，新安装不可用',
          '已安装者不再收到新版本更新',
          '人设仍仅经鉴权 detail 内存态下发，本次下架不删除任何定义版本记录',
        ]}
        onConfirm={async () => {
          if (!retiring) {
            return;
          }
          await retireExpert(retiring.expert_id);
          message.success('专家已下架');
          setRetiring(null);
          refresh();
        }}
        onCancel={() => setRetiring(null)}
      />
    </Space>
  );
}
