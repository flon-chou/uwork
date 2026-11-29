// 专家定义管理页（US-PLT-04 界面；§5.5 管理列表形态）：PageHeader + DataTable（摘要列表）
// ＋版本历史/定义编辑走 DetailDrawer（弃页内追加 Card）＋下架二次确认。

import {useQuery} from '@tanstack/react-query';
import {App, Button, Space} from 'antd';
import {useState} from 'react';
import {Expert, listExperts, retireExpert} from '@/api/expert';
import ConfirmChange from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import DefinitionEditor from './DefinitionEditor';
import VersionHistory from './VersionHistory';

export default function ExpertsPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Expert | null>(null);
  const [historyOf, setHistoryOf] = useState<Expert | null>(null);
  const [retiring, setRetiring] = useState<Expert | null>(null);
  const list = useQuery({queryKey: ['experts'], queryFn: () => listExperts()});
  const refresh = () => list.refetch();

  return (
    <Space orientation="vertical" size={16} style={{width: '100%'}}>
      <PageHeader
        title="专家定义"
        description="专家定义版本化发布（草稿→发布→退役；人设仅经鉴权 detail 内存态下发）"
        actions={
          <Button type="primary" onClick={() => setCreating(true)}>
            新建专家
          </Button>
        }
      />
      <DataTable<Expert>
        rowKey="expert_id"
        loading={list.isLoading}
        dataSource={list.data?.items ?? []}
        pagination={{pageSize: 20}}
        columns={[
          {title: '名称', dataIndex: 'display_name', key: 'display_name', ellipsis: true},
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
            render: (value: string) => <StatusTag status={value} />,
          },
          {
            title: '操作',
            key: 'actions',
            render: (_, expert) => (
              <Space>
                <Button type="link" size="small" onClick={() => setEditing(expert)}>
                  新版本
                </Button>
                <Button type="link" size="small" onClick={() => setHistoryOf(expert)}>
                  版本历史
                </Button>
                {expert.status !== 'retired' && (
                  <Button type="link" size="small" onClick={() => setRetiring(expert)}>
                    下架
                  </Button>
                )}
              </Space>
            ),
          },
        ]}
      />
      <VersionHistory
        expert={historyOf}
        open={historyOf !== null}
        onClose={() => setHistoryOf(null)}
        onChanged={refresh}
      />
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
          message.success('专家已下架（市场列表即时不可见）');
          setRetiring(null);
          refresh();
        }}
        onCancel={() => setRetiring(null)}
      />
    </Space>
  );
}
