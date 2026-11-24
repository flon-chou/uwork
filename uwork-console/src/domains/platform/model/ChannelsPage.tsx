// 渠道管理页：短创建只收集连接信息，随后进入结构化 Drawer 配置模型与策略。
// 预设仅填充非敏感默认值；密钥只在创建或显式轮换时提交，界面永不回显明文。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Space,
  theme,
  Typography,
} from 'antd';
import {useState} from 'react';
import {
  createChannel,
  listChannelPresets,
  listChannels,
  probeChannel,
  type Channel,
  type ChannelCreateRequest,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import StatusTag from '@/components/StatusTag';
import ChannelDrawer from './ChannelDrawer';

interface ChannelCreateForm {
  name: string;
  provider: string;
  base_url: string;
  api_key: string;
  priority: number | null;
  weight: number | null;
}

const INITIAL_CREATE: ChannelCreateForm = {
  name: '',
  provider: '',
  base_url: '',
  api_key: '',
  priority: 0,
  weight: 1,
};

const CUSTOM_PROVIDER = '__custom__';
const DEFAULT_RETRY = {max_retries: 1, timeout_ms: 120000};
const DEFAULT_MAPPING = {
  passthrough_fields: ['model', 'messages', 'stream'],
  rename: {},
  protocol: 'openai' as const,
};

export default function ChannelsPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [createForm] = Form.useForm<ChannelCreateForm>();
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState(CUSTOM_PROVIDER);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerChannel, setDrawerChannel] = useState<Channel | null>(null);
  const [probes, setProbes] = useState<Record<string, string>>({});
  const [probing, setProbing] = useState<string | null>(null);
  const list = useQuery({queryKey: ['channels'], queryFn: listChannels});
  const presets = useQuery({queryKey: ['channel-presets'], queryFn: listChannelPresets});
  const selectedPresetDefinition = presets.data?.find(item => item.provider === selectedPreset);

  const openCreate = () => {
    createForm.resetFields();
    setSelectedPreset(CUSTOM_PROVIDER);
    setCreateError(null);
    setCreateOpen(true);
  };

  const choosePreset = (value: string) => {
    setSelectedPreset(value);
    const preset = presets.data?.find(item => item.provider === value);
    createForm.setFieldsValue({
      provider: preset?.provider ?? '',
      base_url: preset?.base_url ?? '',
    });
    // 不触碰 api_key，也不在此提交创建；预设选择与创建动作保持分离。
  };

  const submitCreate = async (values: ChannelCreateForm) => {
    const preset =
      selectedPresetDefinition?.provider === values.provider.trim() ? selectedPresetDefinition : undefined;
    const body: ChannelCreateRequest = {
      name: values.name.trim(),
      provider: values.provider.trim(),
      base_url: values.base_url.trim(),
      api_key: values.api_key,
      priority: values.priority ?? 0,
      weight: values.weight ?? 1,
      retry_policy: {...DEFAULT_RETRY},
      param_mapping: preset?.param_mapping ?? {...DEFAULT_MAPPING, rename: {}},
      model_catalog: [],
    };
    setCreating(true);
    setCreateError(null);
    try {
      const created = await createChannel(body);
      message.success('渠道已创建，请继续配置模型与策略');
      void queryClient.invalidateQueries({queryKey: ['channels']});
      setCreateOpen(false);
      createForm.resetFields();
      setDrawerChannel(created);
      setDrawerOpen(true);
    } catch (cause) {
      const failure = formatApiError(cause, '渠道创建失败，请检查填写内容后重试');
      const metadata = [
        failure.code,
        failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
      ].filter(Boolean);
      setCreateError(
        `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`,
      );
    } finally {
      setCreating(false);
    }
  };

  const probe = async (id: string) => {
    setProbing(id);
    try {
      const result = await probeChannel(id);
      setProbes(previous => ({
        ...previous,
        [id]: `${result.ok ? '连通' : '失败'}（HTTP ${result.http_status ?? '-'}，${result.latency_ms}ms，${result.checked_at}）`,
      }));
    } catch (cause) {
      const failure = formatApiError(cause, '渠道探活失败，请稍后重试');
      const metadata = [
        failure.code,
        failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
      ].filter(Boolean);
      const detail = `${failure.detail}${
        metadata.length > 0 ? `（${metadata.join('，')}）` : ''
      }`;
      setProbes(previous => ({
        ...previous,
        [id]: `失败（${detail}，${new Date().toISOString()}）`,
      }));
    } finally {
      setProbing(null);
    }
  };

  return (
    <>
      <PageHeader
        title="模型渠道"
        description="上游渠道接入：路由优先级/权重、结构化透传白名单、密钥信封加密（界面永不回显明文）"
        actions={
          <Button type="primary" onClick={openCreate}>
            新建渠道
          </Button>
        }
      />
      <Alert
        type="info"
        showIcon
        style={{marginBottom: token.marginLG}}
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
          {title: 'API 地址', dataIndex: 'base_url', key: 'base_url', ellipsis: true},
          {title: '优先级/权重', key: 'pw', render: (_, c) => `${c.priority} / ${c.weight}`},
          {
            title: '状态',
            dataIndex: 'status',
            key: 'status',
            render: (value: Channel['status']) => <StatusTag status={value} />,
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
                <Button
                  type="link"
                  size="small"
                  loading={probing === c.id}
                  onClick={() => probe(c.id)}>
                  探活
                </Button>
                <Button
                  type="link"
                  size="small"
                  onClick={() => {
                    setDrawerChannel(c);
                    setDrawerOpen(true);
                  }}>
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
          style={{marginTop: token.marginXS}}
          type={result.startsWith('连通') ? 'success' : 'error'}
          showIcon
          title={`渠道 ${id} 最近探活：${result}（探活仅做上游连通性检查，不发用户流量）`}
        />
      ))}
      <Modal
        open={createOpen}
        title="新建渠道"
        width={560}
        footer={null}
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden>
        <Form
          form={createForm}
          layout="vertical"
          disabled={creating}
          preserve={false}
          initialValues={INITIAL_CREATE}
          onFinish={submitCreate}>
          <Alert
            type="info"
            showIcon
            title="先选择供应商预设；预设只填充非敏感默认值，不会自动创建渠道。"
            style={{marginBottom: token.marginLG}}
          />
          {presets.isError && (
            <Alert
              type="error"
              showIcon
              title="供应商预设加载失败，可先选择自定义供应商后重试。"
              style={{marginBottom: token.marginMD}}
            />
          )}
          <Form.Item label="供应商预设" required>
            <Radio.Group
              aria-label="供应商预设"
              value={selectedPreset}
              onChange={event => choosePreset(String(event.target.value))}
              disabled={creating || presets.isLoading}>
              <Space wrap direction="vertical" size={token.marginXS}>
                {(presets.data ?? []).map(preset => (
                  <Radio.Button key={preset.provider} value={preset.provider}>
                    {preset.label}
                  </Radio.Button>
                ))}
                <Radio.Button value={CUSTOM_PROVIDER}>自定义</Radio.Button>
              </Space>
            </Radio.Group>
          </Form.Item>
          {selectedPresetDefinition && (
            <Typography.Paragraph type="secondary">
              {selectedPresetDefinition.thinking}
            </Typography.Paragraph>
          )}
          <Form.Item
            name="name"
            label="名称"
            rules={[{required: true, whitespace: true, message: '请输入渠道名称'}]}>
            <Input />
          </Form.Item>
          <Form.Item
            name="provider"
            label="供应商"
            rules={[{required: true, whitespace: true, message: '请输入供应商标识'}]}>
            <Input placeholder="例如 deepseek，自定义供应商在此填写" />
          </Form.Item>
          <Form.Item
            name="base_url"
            label="API 地址"
            rules={[
              {required: true, whitespace: true, message: '请输入 API 地址'},
              {
                validator: (_, value: string | undefined) =>
                  !value || isHttpUrl(value)
                    ? Promise.resolve()
                    : Promise.reject(new Error('请输入合法的 HTTP(S) 地址')),
              },
            ]}>
            <Input placeholder="https://api.example.com/v1" />
          </Form.Item>
          <Form.Item
            name="api_key"
            label="API 密钥"
            rules={[{required: true, whitespace: true, message: '请输入 API 密钥'}]}>
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Flex gap={token.marginLG}>
            <Form.Item
              name="priority"
              label="优先级"
              rules={[{required: true, message: '请输入优先级'}]}>
              <InputNumber min={0} precision={0} style={{width: 120}} />
            </Form.Item>
            <Form.Item
              name="weight"
              label="权重"
              rules={[{required: true, message: '请输入权重'}]}>
              <InputNumber min={1} precision={0} style={{width: 120}} />
            </Form.Item>
          </Flex>
          {createError && (
            <Alert type="error" showIcon title={createError} style={{marginBottom: token.marginMD}} />
          )}
          <Button type="primary" htmlType="submit" loading={creating}>
            创建并继续配置
          </Button>
        </Form>
      </Modal>
      <ChannelDrawer
        open={drawerOpen}
        channel={drawerChannel}
        onClose={() => setDrawerOpen(false)}
        onSaved={updated => {
          setDrawerChannel(updated);
          void queryClient.invalidateQueries({queryKey: ['channels']});
        }}
      />
    </>
  );
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}
