// 渠道管理页（US-PLT-05 界面）：CRUD＋探活＋JSON 编辑；密钥仅「已配置＋更新时间」（红线：永不回显明文）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Form, Input, InputNumber, Modal, Space} from 'antd';
import {useState} from 'react';
import {
  Channel,
  createChannel,
  listChannels,
  patchChannel,
  probeChannel,
} from '@/api/model';
import ConfirmChange from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import StatusTag from '@/components/StatusTag';
import PageHeader from '@/components/PageHeader';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';

interface ChannelForm {
  id?: string;
  name: string;
  provider: string;
  base_url: string;
  api_key?: string;
  priority: number;
  weight: number;
  retry_policy: string;
  param_mapping: string;
  model_catalog: string;
}

/** JSON 字段校验：语法错误在字段下即时呈现（§6 Form 规范）。 */
function validateJson(value: string | undefined, field: string): Promise<void> {
  try {
    JSON.parse(value || '{}');
    return Promise.resolve();
  } catch {
    return Promise.reject(new Error(`${field} 不是合法 JSON`));
  }
}

export default function ChannelsPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<ChannelForm | null>(null);
  const [probes, setProbes] = useState<Record<string, string>>({});
  const list = useQuery({queryKey: ['channels'], queryFn: listChannels});

  // 待确认载荷：编辑目标 ID 来自选中记录（state），不依赖表单字段（表单不注册 id 字段）
  const [pending, setPending] = useState<{id: string; values: ChannelForm} | null>(null);

  const buildBody = (values: ChannelForm): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      name: values.name,
      provider: values.provider,
      base_url: values.base_url,
      priority: Number(values.priority ?? 0),
      weight: Number(values.weight ?? 1),
      retry_policy: JSON.parse(values.retry_policy || '{}'),
      param_mapping: JSON.parse(values.param_mapping || '{}'),
      model_catalog: JSON.parse(values.model_catalog || '[]'),
    };
    if (values.api_key) {
      body['api_key'] = values.api_key;
    }
    return body;
  };

  const submit = async (values: ChannelForm) => {
    if (editing?.id) {
      // 变更类操作走二次确认（US-PLT-01）；目标 ID 取选中记录，不取表单值
      setPending({id: editing.id, values});
      return;
    }
    await createChannel(buildBody(values));
    message.success('渠道已创建');
    setEditing(null);
    queryClient.invalidateQueries({queryKey: ['channels']});
  };

  const confirmSave = async () => {
    if (!pending) {
      return;
    }
    await patchChannel(pending.id, buildBody(pending.values));
    message.success('渠道已更新');
    setPending(null);
    setEditing(null);
    queryClient.invalidateQueries({queryKey: ['channels']});
  };

  const probe = async (id: string) => {
    const result = await probeChannel(id);
    setProbes(previous => ({
      ...previous,
      [id]: `${result.ok ? '连通' : '失败'}（HTTP ${result.http_status ?? '-'}，${result.latency_ms}ms，${result.checked_at}）`,
    }));
  };

  return (
    <>
      <PageHeader
        title="模型渠道"
        description="上游渠道接入：路由优先级/权重、透传白名单、密钥信封加密（界面永不回显明文）"
        actions={
          <Button
            type="primary"
            onClick={() =>
              setEditing({
              name: '',
              provider: '',
              base_url: '',
              priority: 0,
              weight: 1,
              retry_policy: '{"max_retries":2,"timeout_ms":30000}',
              param_mapping: '{"passthrough_fields":["model","messages","stream","enable_thinking","thinking_budget","reasoning_effort"]}',
              model_catalog: '[]',
            })
          }>
            新建渠道
          </Button>
        }
      />
      <Alert
        type="info"
        showIcon
        style={{marginBottom: 16}}
        title="密钥只在云端加密存储，界面永不回显明文（仅显示「已配置」与更新时间）。"
      />
      <DataTable<Channel>
        rowKey="id"
        loading={list.isLoading}
        dataSource={list.data ?? []}
        pagination={false}
        columns={[
          {title: '名称', dataIndex: 'name', key: 'name', ellipsis: true},
          {title: '供应商', dataIndex: 'provider', key: 'provider'},
          {title: 'base_url', dataIndex: 'base_url', key: 'base_url'},
          {title: '优先级/权重', key: 'pw', render: (_, c) => `${c.priority} / ${c.weight}`},
          {
            title: '状态',
            dataIndex: 'status',
            key: 'status',
            render: (value: string) => <StatusTag status={value} />,
          },
          {
            title: '密钥',
            key: 'key',
            render: (_, c) => (
              <SecretConfiguredTag configured={c.api_key_configured} updatedAt={c.updated_at} />
            ),
          },
          {
            title: '操作',
            key: 'actions',
            render: (_, c) => (
              <Space>
                <Button type="link" size="small" onClick={() => probe(c.id)}>
                  探活
                </Button>
                <Button
                  type="link"
                  size="small"
                  onClick={() =>
                    setEditing({
                      id: c.id,
                      name: c.name,
                      provider: c.provider,
                      base_url: c.base_url,
                      priority: c.priority,
                      weight: c.weight,
                      retry_policy: JSON.stringify(c.retry_policy, null, 0),
                      param_mapping: JSON.stringify(c.param_mapping, null, 0),
                      model_catalog: JSON.stringify(c.model_catalog, null, 0),
                    })
                  }>
                  编辑
                </Button>
              </Space>
            ),
          },
        ]}
      />
      {Object.entries(probes).map(([id, result]) => (
        <Alert
          key={id}
          style={{marginTop: 8}}
          type={result.includes('连通') ? 'success' : 'error'}
          showIcon
          title={`渠道 ${id} 最近探活：${result}（探活仅做上游连通性检查，不发用户流量）`}
        />
      ))}
      <Modal
        open={editing !== null}
        title={editing?.id ? '编辑渠道' : '新建渠道'}
        footer={null}
        onCancel={() => setEditing(null)}>
        {editing && (
          <Form layout="vertical" onFinish={submit} initialValues={editing} key={editing.id ?? 'new'}>
            <Form.Item name="name" label="名称" rules={[{required: true}]}>
              <Input />
            </Form.Item>
            <Form.Item name="provider" label="供应商" rules={[{required: true}]}>
              <Input />
            </Form.Item>
            <Form.Item name="base_url" label="base_url" rules={[{required: true}]}>
              <Input />
            </Form.Item>
            <Form.Item
              name="api_key"
              label={editing.id ? 'API 密钥（留空则不变更）' : 'API 密钥'}
              rules={[{required: !editing.id}]}>
              <Input.Password placeholder={editing.id ? '已配置——留空保持不变' : ''} />
            </Form.Item>
            <Space>
              <Form.Item name="priority" label="优先级" initialValue={0}>
                <InputNumber min={0} style={{width: 120}} />
              </Form.Item>
              <Form.Item name="weight" label="权重" initialValue={1}>
                <InputNumber min={1} style={{width: 120}} />
              </Form.Item>
            </Space>
            <Form.Item
              name="retry_policy"
              label="retry_policy JSON"
              rules={[
                {required: true},
                {validator: (_, value) => validateJson(value, 'retry_policy')},
              ]}>
              <Input.TextArea rows={2} />
            </Form.Item>
            <Form.Item
              name="param_mapping"
              label="param_mapping JSON（透传白名单＋原生映射）"
              rules={[
                {required: true},
                {validator: (_, value) => validateJson(value, 'param_mapping')},
              ]}>
              <Input.TextArea rows={3} />
            </Form.Item>
            <Form.Item
              name="model_catalog"
              label="model_catalog JSON（平台统一目录）"
              rules={[
                {required: true},
                {validator: (_, value) => validateJson(value, 'model_catalog')},
              ]}>
              <Input.TextArea rows={3} />
            </Form.Item>
            <Button type="primary" htmlType="submit">
              {editing.id ? '保存（二次确认）' : '创建'}
            </Button>
          </Form>
        )}
      </Modal>
      <ConfirmChange
        open={pending !== null}
        title="保存渠道变更"
        diffRows={[
          {field: '密钥', before: '已配置（不回显）', after: pending?.values.api_key ? '轮换为新密钥' : '不变'},
          {field: '优先级/权重', after: `${pending?.values.priority} / ${pending?.values.weight}`},
          {field: 'param_mapping', after: pending ? '见表单（JSON 结构校验已过）' : undefined},
        ]}
        impact={['渠道变更对新调用生效（路由优先级/权重）', '密钥轮换后旧密钥立即失效']}
        onConfirm={confirmSave}
        onCancel={() => setPending(null)}
      />
    </>
  );
}
