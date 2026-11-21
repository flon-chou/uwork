// 模型能力与逐模型默认档页（US-PLT-06 界面）：官方卡字段与平台覆盖值并列；四类覆盖表单；
// 冲突合并口径提示（能力以官方卡为准、商业以云端为准——§9.2）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Switch} from 'antd';
import {useState} from 'react';
import {ModelView, listModels, publishOverlay} from '@/api/model';
import ConfirmChange from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';

interface OverlayForm {
  model_id: string;
  is_available: boolean;
  display_group?: string;
  sort_order: number;
  default_level: string;
  default_window_ratio: string;
  level_map: string;
  thinking_ineffective_risk: boolean;
}

export default function OverlayPage() {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<OverlayForm | null>(null);
  const models = useQuery({queryKey: ['models'], queryFn: listModels});

  // 待确认载荷：覆盖目标 model_id 来自选中记录（编辑态）或新建表单（注册字段），不依赖未注册字段
  const [pending, setPending] = useState<{modelId: string; values: OverlayForm} | null>(null);

  const submit = (values: OverlayForm) => {
    const modelId = editing?.model_id || values.model_id;
    if (!modelId) {
      return;
    }
    // 变更类操作走二次确认（US-PLT-01）
    setPending({modelId, values});
  };

  const confirmPublish = async () => {
    if (!pending) {
      return;
    }
    await publishOverlay(pending.modelId, {
      is_available: pending.values.is_available,
      display_group: pending.values.display_group || null,
      sort_order: Number(pending.values.sort_order ?? 0),
      default_level: pending.values.default_level,
      default_window_ratio: Number(pending.values.default_window_ratio ?? 0.5),
      level_map: JSON.parse(pending.values.level_map || '{}'),
      thinking_ineffective_risk: pending.values.thinking_ineffective_risk,
    });
    setPending(null);
    setEditing(null);
    queryClient.invalidateQueries({queryKey: ['models']});
  };

  return (
    <>
      <PageHeader
        title="能力与默认档"
        description="客户端展示＝官方模型能力卡＋云端覆盖；冲突时能力以官方卡为准、商业以云端为准"
        actions={
          <Button
            type="primary"
            onClick={() =>
              setEditing({
                model_id: '',
                is_available: true,
                sort_order: 0,
                default_level: 'medium',
                default_window_ratio: '0.5',
                level_map: '{}',
                thinking_ineffective_risk: false,
              })
            }>
            配置模型覆盖
          </Button>
        }
      />
      <Alert
        type="info"
        showIcon
        style={{marginBottom: 16}}
        title="合并口径：客户端展示＝官方模型能力卡（能力/窗口）＋云端覆盖（可用性/价格/展示/默认档）；冲突时能力以官方卡为准，商业以云端为准。"
      />
      <DataTable<ModelView>
        rowKey="model_id"
        loading={models.isLoading}
        dataSource={models.data ?? []}
        pagination={false}
        columns={[
          {title: '模型', dataIndex: 'model_id', key: 'model_id', ellipsis: true},
          {
            title: '官方卡 · 上下文窗口',
            key: 'context',
            render: (_, m) => (m.context_size ? String(m.context_size) : '未知'),
          },
          {
            title: '官方卡 · 支持思考',
            key: 'thinking',
            render: (_, m) =>
              m.thinking_supported === undefined ? (
                <StatusTag status="pending" label="未知" />
              ) : m.thinking_supported ? (
                <StatusTag status="published" label="支持" />
              ) : (
                <StatusTag status="disabled" label="不支持" />
              ),
          },
          {
            title: '平台覆盖 · 可用',
            key: 'available',
            render: (_, m) => (
              <StatusTag status={m.is_available ? 'published' : 'disabled'} label={m.is_available ? '可用' : '不可用'} />
            ),
          },
          {
            title: '平台覆盖 · 默认档/窗口比',
            key: 'level',
            render: (_, m) =>
              `${(m['default_level'] as string) ?? '—'} / ${m['default_window_ratio'] ?? '—'}`,
          },
          {
            title: '操作',
            key: 'actions',
            render: (_, m) => (
              <a
                onClick={() =>
                  setEditing({
                    model_id: m.model_id,
                    is_available: m.is_available ?? true,
                    display_group: (m['display_group'] as string) ?? '',
                    sort_order: (m['sort_order'] as number) ?? 0,
                    default_level: (m['default_level'] as string) ?? 'medium',
                    default_window_ratio: String(m['default_window_ratio'] ?? 0.5),
                    level_map: JSON.stringify(m['level_map'] ?? {}),
                    thinking_ineffective_risk: Boolean(m['thinking_ineffective_risk']),
                  })
                }>
                配置覆盖
              </a>
            ),
          },
        ]}
      />
      <Modal
        open={editing !== null}
        title={`覆盖配置 ${editing?.model_id ?? ''}`}
        footer={null}
        onCancel={() => setEditing(null)}>
        {editing && (
          <Form layout="vertical" onFinish={submit} initialValues={editing} key={editing.model_id}>
            {!editing.model_id && (
              <Form.Item name="model_id" label="model_id" rules={[{required: true}]}>
                <Input />
              </Form.Item>
            )}
            <Form.Item name="is_available" label="可用性（商业化规则）" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Space>
              <Form.Item name="display_group" label="展示分组">
                <Input style={{width: 160}} />
              </Form.Item>
              <Form.Item name="sort_order" label="排序" initialValue={0}>
                <InputNumber min={0} style={{width: 100}} />
              </Form.Item>
            </Space>
            <Space>
              <Form.Item name="default_level" label="默认思考档" initialValue="medium">
                <Select
                  style={{width: 120}}
                  options={['off', 'low', 'medium', 'high', 'max'].map(level => ({
                    value: level,
                    label: level,
                  }))}
                />
              </Form.Item>
              <Form.Item
                name="default_window_ratio"
                label="默认窗口比例 (0,1]"
                initialValue="0.5"
                rules={[
                  {
                    validator: (_, value) =>
                      Number(value) > 0 && Number(value) <= 1
                        ? Promise.resolve()
                        : Promise.reject(new Error('必须在 (0, 1] 内')),
                  },
                ]}>
                <Input style={{width: 120}} />
              </Form.Item>
            </Space>
            <Form.Item name="level_map" label="level_map JSON（仅无原生档位供应商需要）" initialValue="{}">
              <Input.TextArea rows={2} />
            </Form.Item>
            <Form.Item
              name="thinking_ineffective_risk"
              label="思考不生效高风险标记"
              valuePropName="checked">
              <Switch />
            </Form.Item>
            <Button type="primary" htmlType="submit">
              保存（二次确认）
            </Button>
          </Form>
        )}
      </Modal>
      <ConfirmChange
        open={pending !== null}
        title={`发布覆盖 ${pending?.modelId ?? ''}`}
        diffRows={[
          {field: '可用性', after: pending?.values.is_available ? '可用' : '不可用'},
          {field: '默认档', after: pending?.values.default_level},
          {field: '默认窗口比例', after: pending?.values.default_window_ratio},
        ]}
        impact={[
          '覆盖经新轮次生效（§9.2 合并：能力以官方卡为准，商业以云端为准）',
          'thinking_ineffective_risk 标记联动客户端下一轮提示切换',
        ]}
        onConfirm={confirmPublish}
        onCancel={() => setPending(null)}
      />
    </>
  );
}