// 能力类别字典管理页（平台运营专属，路由 /ops/capability-categories；§3.17 登记，2026-12-02）。
// 平台级全局字典，插件/技能/连接器三域共用。下架走逻辑下架（status=unpublished），禁硬删——
// 存量能力仍可解名，新选择不可用；被引用类别下架给提示但不阻断（校验对存量 code 豁免）。
// 分类单选策略由能力侧校验强制，本页只维护字典本体。

import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  theme,
} from 'antd';
import type {ColumnsType} from 'antd/es/table';
import {EditOutlined, PlusOutlined} from '@ant-design/icons';
import {useState} from 'react';
import {
  createCategory,
  delistCategory,
  manageCategories,
  restoreCategory,
  updateCategory,
  type CapabilityCategory,
  type CapabilityCategoryPayload,
  type CapabilityKind,
} from '@/api/capabilityCategories';
import {formatApiError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

const KIND_OPTIONS = [
  {label: '插件', value: 'plugin'},
  {label: '技能', value: 'skill'},
  {label: '连接器', value: 'connector'},
];
const KIND_LABEL: Record<string, string> = {plugin: '插件', skill: '技能', connector: '连接器'};

function failureText(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [failure.code, failure.traceId ? `trace_id: ${failure.traceId}` : undefined]
    .filter(Boolean);
  return `${failure.detail}${metadata.length ? `（${metadata.join('，')}）` : ''}`;
}

export default function CapabilityCategoryPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CapabilityCategory | null>(null);
  const [delistTarget, setDelistTarget] = useState<CapabilityCategory | null>(null);
  const [form] = Form.useForm<CapabilityCategoryPayload>();

  const list = useQuery({
    queryKey: ['capability-categories', 'manage'],
    queryFn: manageCategories,
  });
  const categories = list.data ?? [];

  const invalidate = () => queryClient.invalidateQueries({queryKey: ['capability-categories']});

  const saveMutation = useMutation({
    mutationFn: (values: CapabilityCategoryPayload) =>
      editing ? updateCategory(editing.code, values) : createCategory(values),
    onSuccess: async () => {
      message.success(editing ? '类别已更新（新选择即时生效）' : '类别已创建（新选择即时生效）');
      setModalOpen(false);
      setEditing(null);
      form.resetFields();
      await invalidate();
    },
    onError: cause => message.error(failureText(cause, '保存失败')),
  });

  const statusMutation = useMutation({
    mutationFn: ({code, delist}: {code: string; delist: boolean}) =>
      delist ? delistCategory(code) : restoreCategory(code),
    onSuccess: async (_, vars) => {
      message.success(vars.delist
        ? '类别已下架（存量能力仍显示类别名，新选择不可用）'
        : '类别已重新启用（新选择即时生效）');
      await invalidate();
    },
  });

  const restoreCategoryRow = async (record: CapabilityCategory) => {
    try {
      await statusMutation.mutateAsync({code: record.code, delist: false});
    } catch (cause) {
      message.error(failureText(cause, '操作失败'));
    }
  };

  const submit = async () => {
    let values: CapabilityCategoryPayload;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    saveMutation.mutate(values);
  };

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    form.setFieldsValue({
      applies_to: ['plugin', 'skill', 'connector'],
      sort_order: categories.length + 1,
    });
    setModalOpen(true);
  };

  const openEdit = (record: CapabilityCategory) => {
    setEditing(record);
    form.setFieldsValue({
      code: record.code,
      label: record.label,
      description: record.description ?? undefined,
      applies_to: record.applies_to,
      sort_order: record.sort_order,
    });
    setModalOpen(true);
  };

  const columns: ColumnsType<CapabilityCategory> = [
    {title: '排序', dataIndex: 'sort_order', width: 70},
    {
      title: 'code',
      dataIndex: 'code',
      width: 180,
      render: value => <Typography.Text code>{value}</Typography.Text>,
    },
    {title: '显示名', dataIndex: 'label', width: 140},
    {
      title: '适用能力',
      dataIndex: 'applies_to',
      width: 200,
      render: (values: CapabilityKind[]) => (
        <Space size={4} wrap>
          {values.map(value => (
            <Tag key={value}>{KIND_LABEL[value] ?? value}</Tag>
          ))}
        </Space>
      ),
    },
    {title: '判定口径', dataIndex: 'description', ellipsis: true},
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: value => (value === 'published'
        ? <StatusTag status="published" label="已启用" />
        : <StatusTag status="retired" label="已下架" />),
    },
    {title: '被引用', dataIndex: 'reference_count', width: 80, render: value => value ?? 0},
    {
      title: '操作',
      width: 160,
      fixed: 'right',
      render: (_, record) => (
        <Space size={4}>
          <Button size="small" type="text" icon={<EditOutlined />} onClick={() => openEdit(record)}>
            编辑
          </Button>
          {record.status === 'published' ? (
            <Button size="small" type="text" danger onClick={() => setDelistTarget(record)}>
              下架
            </Button>
          ) : (
            <Button
              size="small"
              type="text"
              onClick={() => void restoreCategoryRow(record)}>
              重新启用
            </Button>
          )}
        </Space>
      ),
    },
  ];

  return (
    <div>
      <PageHeader
        title="能力类别"
        description="平台级全局字典 · 插件/技能/连接器共用 · 仅平台运营可维护"
        actions={
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
            新建类别
          </Button>
        }
      />

      {list.isError ? (
        <Alert
          type="error"
          showIcon
          title={failureText(list.error, '类别列表加载失败')}
          action={<Button onClick={() => list.refetch()}>重试</Button>}
        />
      ) : list.isLoading ? (
        <div style={{textAlign: 'center', padding: token.paddingXL}}>
          <Spin />
        </div>
      ) : (
        <Table<CapabilityCategory>
          rowKey="code"
          columns={columns}
          dataSource={categories}
          pagination={false}
          scroll={{x: 900}}
          locale={{emptyText: '暂无类别，点击右上角新建'}}
        />
      )}

      <Modal
        title={editing ? '编辑类别' : '新建类别'}
        open={modalOpen}
        onCancel={() => {
          if (!saveMutation.isPending) {
            setModalOpen(false);
            setEditing(null);
          }
        }}
        onOk={submit}
        confirmLoading={saveMutation.isPending}
        okText={editing ? '保存' : '创建'}
        cancelText="取消"
        centered
        destroyOnHidden
        modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
        styles={{
          container: {
            background: 'var(--mk-bg-elevated)',
            border: '1px solid var(--mk-border-default)',
            boxShadow: token.boxShadowSecondary,
          },
        }}>
        <Form form={form} layout="vertical">
          <Form.Item
            name="code"
            label="code（稳定机器码）"
            rules={[
              {required: true, message: '请输入 code'},
              {
                pattern: /^[a-z0-9][a-z0-9-]{0,31}$/,
                message: '小写字母数字连字符（1-32 位）',
              },
            ]}>
            <Input placeholder="product-design" disabled={!!editing} maxLength={32} />
          </Form.Item>
          <Form.Item name="label" label="显示名" rules={[{required: true, message: '请输入显示名'}]}>
            <Input placeholder="产品设计" maxLength={64} />
          </Form.Item>
          <Form.Item
            name="applies_to"
            label="适用能力"
            rules={[{required: true, message: '至少适用一种能力类型'}]}>
            <Select mode="multiple" options={KIND_OPTIONS} placeholder="选择适用能力类型" />
          </Form.Item>
          <Form.Item name="description" label="判定口径（跨能力类型语义）">
            <Input.TextArea
              rows={2}
              maxLength={255}
              placeholder="skill=设计方法论；connector=Figma/蓝湖等设计工具"
            />
          </Form.Item>
          <Form.Item name="sort_order" label="排序">
            <InputNumber min={0} style={{width: '100%'}} />
          </Form.Item>
        </Form>
      </Modal>

      <ConfirmChange
        open={delistTarget !== null}
        title={`下架类别 ${delistTarget?.label ?? ''}`}
        diffRows={[{field: '状态', before: '已启用', after: '已下架'}]}
        impact={[
          `当前被 ${delistTarget?.reference_count ?? 0} 个能力引用；存量仍显示类别名，新选择不可用，不阻断`,
          '下架后可随时重新启用（重新启用后新选择恢复可选）',
        ]}
        confirmText="确认下架"
        onConfirm={async () => {
          if (!delistTarget) return;
          await statusMutation.mutateAsync({code: delistTarget.code, delist: true});
          setDelistTarget(null);
        }}
        onCancel={() => setDelistTarget(null)}
      />
    </div>
  );
}