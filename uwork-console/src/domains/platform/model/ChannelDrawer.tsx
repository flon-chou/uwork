// 渠道结构化配置 Drawer：连接、模型同步与手动目录、策略分页签编辑。
// 普通变更在抽屉内展示摘要并单次 PATCH；仅密钥轮换与停用使用 ConfirmChange。

import {PlusOutlined} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Tabs,
  theme,
  Typography,
} from 'antd';
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {
  patchChannel,
  type CatalogEntry,
  type Channel,
  type ChannelPatchRequest,
  type ChannelProtocol,
  type RetryPolicy,
} from '@/api/model';
import {formatApiError, sanitizeApiError} from '@/api/http';
import ConfirmChange, {type DiffRow} from '@/components/ConfirmChange';
import DataTable from '@/components/DataTable';
import DetailDrawer from '@/components/DetailDrawer';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import StatusTag from '@/components/StatusTag';
import ModelPicker from './ModelPicker';
import ParamMappingFields, {
  type ParamMappingFieldsHandle,
  type ParamMappingFieldsValue,
  type ParamRenameRow,
} from './ParamMappingFields';

export interface ChannelDrawerProps {
  open: boolean;
  channel: Channel | null;
  onClose: () => void;
  onSaved: (channel: Channel) => void;
}

interface ChannelDrawerValues {
  name: string;
  provider: string;
  base_url: string;
  priority: number | null;
  weight: number | null;
  api_key?: string;
  retry_policy: RetryPolicy;
  protocol: ChannelProtocol;
  model_catalog: CatalogEntry[];
}

interface PendingChange {
  title: string;
  patch: ChannelPatchRequest;
  rows: DiffRow[];
  impact: string[];
  successText: string;
}

interface CatalogRow extends Partial<CatalogEntry> {
  key: number;
  index: number;
}

const DEFAULT_RETRY: RetryPolicy = {max_retries: 1, timeout_ms: 120000};
const DEFAULT_PASSTHROUGH = ['model', 'messages', 'stream'];

export default function ChannelDrawer({open, channel, onClose, onSaved}: ChannelDrawerProps) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<ChannelDrawerValues>();
  const watchedBaseUrl = Form.useWatch('base_url', form);
  const apiAddressChanged = Boolean(
    channel && typeof watchedBaseUrl === 'string' && watchedBaseUrl.trim() !== channel.base_url,
  );
  const mappingRef = useRef<ParamMappingFieldsHandle>(null);
  const [activeTab, setActiveTab] = useState('connection');
  const [modelPickerMounted, setModelPickerMounted] = useState(false);
  const [draft, setDraft] = useState<ChannelDrawerValues | null>(null);
  const [mapping, setMapping] = useState<ParamMappingFieldsValue>({
    passthroughFields: [],
    rename: [],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);

  useEffect(() => {
    if (!open || !channel) {
      return;
    }
    const values = toDrawerValues(channel);
    setDraft(values);
    setMapping(toMappingValue(channel));
    setActiveTab('connection');
    setModelPickerMounted(false);
    setError(null);
    setPending(null);
    form.setFieldsValue(values);
  }, [channel, form, open]);

  if (!channel) {
    return null;
  }

  const applyPatch = async (patch: ChannelPatchRequest, successText: string) => {
    setSaving(true);
    setError(null);
    try {
      const updated = await patchChannel(channel.id, patch);
      message.success(successText);
      form.setFieldValue('api_key', '');
      setDraft(previous => (previous ? {...previous, api_key: ''} : previous));
      setPending(null);
      onSaved(updated);
    } catch (cause) {
      const failure = formatApiError(cause, '渠道保存失败，请稍后重试');
      const metadata = [
        failure.code,
        failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
      ].filter(Boolean);
      setError(`${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`);
      throw sanitizeApiError(cause, '请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const submit = async (values: ChannelDrawerValues) => {
    const mappingValid = mappingRef.current ? await mappingRef.current.validate() : true;
    if (!mappingValid) {
      return;
    }
    const patch = buildPatch(channel, values, mapping);
    if (patch.api_key) {
      const addressChanged = patch.base_url !== undefined;
      setPending({
        title: addressChanged ? '更新渠道地址与密钥' : '轮换渠道密钥',
        patch,
        rows: buildDiffRows(channel, values, mapping),
        impact: addressChanged
          ? ['新密钥仅用于新 API 地址，旧密钥不会转发到新地址', '地址与密钥保存后立即生效']
          : ['新密钥立即生效，旧密钥立即失效', '轮换期间可能导致正在发起的上游请求失败'],
        successText: addressChanged ? '渠道地址与密钥已更新' : '渠道密钥已轮换',
      });
      return;
    }
    if (Object.keys(patch).length === 0) {
      setError('没有需要保存的变更');
      return;
    }
    try {
      await applyPatch(patch, '渠道已更新');
    } catch {
      // 错误已在抽屉内呈现；ConfirmChange 未参与普通保存，不产生未处理拒绝。
    }
  };

  const toggleStatus = async () => {
    if (channel.status === 'active') {
      setPending({
        title: '停用渠道',
        patch: {status: 'disabled'},
        rows: [{field: '状态', before: '启用', after: '停用'}],
        impact: ['停用后渠道不再参与新请求路由', '正在进行的请求不受影响'],
        successText: '渠道已停用',
      });
      return;
    }
    try {
      await applyPatch({status: 'active'}, '渠道已启用');
    } catch {
      // 错误已在抽屉内呈现。
    }
  };

  const confirmPending = async () => {
    if (!pending) {
      return;
    }
    await applyPatch(pending.patch, pending.successText);
  };

  const cancelPending = () => {
    if (pending?.patch.api_key) {
      form.setFieldValue('api_key', '');
      setDraft(previous => (previous ? {...previous, api_key: ''} : previous));
    }
    setPending(null);
  };

  const closeDrawer = () => {
    form.setFieldValue('api_key', '');
    setDraft(previous => (previous ? {...previous, api_key: ''} : previous));
    setPending(null);
    onClose();
  };

  const handleModelsAdded = (models: CatalogEntry[]) => {
    // 批量接口已立即写库；合并当前草稿而不是重置整个表单，避免覆盖尚未保存的连接或策略修改。
    const current = toCatalogEntries(form.getFieldValue('model_catalog'));
    const identifiers = new Set(
      current.flatMap(entry => [entry.model_id?.trim(), entry.upstream_model_id?.trim()]),
    );
    const additions = models.filter(model => {
      const modelId = model.model_id.trim();
      const upstreamId = model.upstream_model_id.trim();
      if (!modelId || !upstreamId || identifiers.has(modelId) || identifiers.has(upstreamId)) {
        return false;
      }
      identifiers.add(modelId);
      identifiers.add(upstreamId);
      return true;
    });
    const nextCatalog = [...current, ...additions];
    form.setFieldsValue({model_catalog: nextCatalog});
    setDraft(previous => (previous ? {...previous, model_catalog: nextCatalog} : previous));
    void queryClient.invalidateQueries({queryKey: ['channels']});
  };

  // 密钥轮换的 diff 只出现在高风险确认中，抽屉摘要始终不重复展示敏感字段。
  const currentRows = draft
    ? buildDiffRows(channel, draft, mapping).filter(row => row.field !== 'API 密钥')
    : [];

  return (
    <>
      <DetailDrawer
        open={open}
        title={`配置渠道 · ${channel.name}`}
        width={720}
        onClose={closeDrawer}
        footer={
          <Space wrap>
            <Button onClick={closeDrawer}>关闭</Button>
            <Button danger={channel.status === 'active'} onClick={toggleStatus} disabled={saving}>
              {channel.status === 'active' ? '停用渠道' : '启用渠道'}
            </Button>
            <Button
              type="primary"
              htmlType="submit"
              form="channel-drawer-form"
              loading={saving}>
              保存变更
            </Button>
          </Space>
        }>
        {error && (
          <Alert
            type="error"
            showIcon
            closable
            title={error}
            onClose={() => setError(null)}
            style={{marginBottom: token.marginLG}}
          />
        )}
        <Form
          key={channel.id}
          id="channel-drawer-form"
          form={form}
          name="channel-drawer"
          layout="vertical"
          preserve={false}
          disabled={saving}
          initialValues={toDrawerValues(channel)}
          onValuesChange={() => setDraft(form.getFieldsValue(true) as ChannelDrawerValues)}
          onFinish={submit}>
          <Tabs
            activeKey={activeTab}
            onChange={key => {
              setActiveTab(key);
              if (key === 'models') {
                setModelPickerMounted(true);
              }
            }}
            items={[
              {
                key: 'connection',
                label: '连接',
                forceRender: true,
                children: (
                  <Flex vertical gap={token.marginLG}>
                    <Alert
                      type="info"
                      showIcon
                      title="密钥只在云端加密存储，界面永不回显明文；普通修改留空保持不变，修改 API 地址必须重新输入新密钥。"
                    />
                    <Flex justify="space-between" align="center">
                      <Typography.Text type="secondary">当前状态</Typography.Text>
                      <StatusTag status={channel.status} />
                    </Flex>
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
                      <Input />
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
                              : Promise.reject(
                                  new Error('请输入不含凭据、查询串或片段的合法 HTTP(S) 地址'),
                                ),
                        },
                      ]}>
                      <Input />
                    </Form.Item>
                    <Flex gap={token.marginLG}>
                      <Form.Item
                        name="priority"
                        label="优先级"
                        rules={[{required: true, message: '请输入优先级'}]}>
                        <InputNumber min={0} precision={0} style={{width: 140}} />
                      </Form.Item>
                      <Form.Item
                        name="weight"
                        label="权重"
                        rules={[{required: true, message: '请输入权重'}]}>
                        <InputNumber min={1} precision={0} style={{width: 140}} />
                      </Form.Item>
                    </Flex>
                    <div>
                      <SecretConfiguredTag
                        configured={channel.api_key_configured}
                        updatedAt={channel.updated_at}
                      />
                    </div>
                    <Form.Item
                      name="api_key"
                      label="API 密钥（留空则不变更）"
                      dependencies={['base_url']}
                      extra={
                        apiAddressChanged
                          ? 'API 地址已修改，必须重新输入新密钥；旧密钥不会转发到新地址。'
                          : '填写新密钥并保存将进入高风险二次确认；确认前后均不展示明文。'
                      }
                      rules={[
                        {
                          validator: (_, value: string | undefined) => {
                            if (apiAddressChanged && !value?.trim()) {
                              return Promise.reject(
                                new Error('修改 API 地址必须重新输入 API 密钥'),
                              );
                            }
                            if (value && (!value.trim() || !isHeaderSafeApiKey(value))) {
                              return Promise.reject(
                                new Error('API 密钥不能为空白或包含控制字符'),
                              );
                            }
                            return Promise.resolve();
                          },
                        },
                      ]}>
                      <Input.Password
                        autoComplete="new-password"
                        placeholder={
                          apiAddressChanged
                            ? '请输入新 API 地址对应的新密钥'
                            : channel.api_key_configured
                              ? '已配置——留空保持不变'
                              : '请输入 API 密钥'
                        }
                      />
                    </Form.Item>
                  </Flex>
                ),
              },
              {
                key: 'models',
                label: '模型',
                forceRender: true,
                children: (
                  <Flex vertical gap={token.marginLG}>
                    <Typography.Title level={5} style={{marginBottom: 0}}>
                      模型同步
                    </Typography.Title>
                    {modelPickerMounted && (
                      <ModelPicker
                        key={channel.id}
                        channelId={channel.id}
                        onAdded={handleModelsAdded}
                      />
                    )}
                    <Typography.Title level={5} style={{marginBottom: 0}}>
                      手动添加
                    </Typography.Title>
                    <Typography.Paragraph type="secondary" style={{marginBottom: 0}}>
                      用于 Anthropic、未知协议或同步失败；平台模型 ID 与上游模型 ID 可分别维护。
                    </Typography.Paragraph>
                    <Form.List
                      name="model_catalog"
                      rules={[
                        {
                          validator: async (_, entries: CatalogEntry[] | undefined) => {
                            const seen = new Set<string>();
                            for (const entry of entries ?? []) {
                              const modelId = entry.model_id?.trim();
                              if (modelId && seen.has(modelId)) {
                                throw new Error('平台模型 ID 不能重复');
                              }
                              if (modelId) {
                                seen.add(modelId);
                              }
                            }
                          },
                        },
                      ]}>
                      {(fields, {add, remove}, {errors}) => (
                        <>
                          <DataTable<CatalogRow>
                            rowKey="key"
                            size="compact"
                            pagination={false}
                            emptyText="尚未添加模型；空目录表示该渠道暂不提供模型。"
                            dataSource={fields.map(field => ({
                              key: field.key,
                              index: field.name,
                              ...(form.getFieldValue(['model_catalog', field.name]) ?? {}),
                            }))}
                            columns={[
                              {
                                title: '平台模型 ID',
                                key: 'model_id',
                                render: (_, row) => (
                                  <Form.Item
                                    name={[row.index, 'model_id']}
                                    noStyle
                                    rules={[
                                      {required: true, whitespace: true, message: '请输入平台模型 ID'},
                                    ]}>
                                    <Input
                                      aria-label={`平台模型 ID（第 ${row.index + 1} 行）`}
                                      placeholder="平台统一模型标识"
                                    />
                                  </Form.Item>
                                ),
                              },
                              {
                                title: '上游模型 ID',
                                key: 'upstream_model_id',
                                render: (_, row) => (
                                  <Form.Item
                                    name={[row.index, 'upstream_model_id']}
                                    noStyle
                                    rules={[
                                      {required: true, whitespace: true, message: '请输入上游模型 ID'},
                                    ]}>
                                    <Input
                                      aria-label={`上游模型 ID（第 ${row.index + 1} 行）`}
                                      placeholder="供应商侧模型标识"
                                    />
                                  </Form.Item>
                                ),
                              },
                              {
                                title: '操作',
                                key: 'actions',
                                width: 72,
                                render: (_, row) => (
                                  <Button
                                    type="link"
                                    danger
                                    aria-label={`移除模型 ${row.index + 1}`}
                                    onClick={() => remove(row.index)}>
                                    移除
                                  </Button>
                                ),
                              },
                            ]}
                          />
                          <Form.ErrorList errors={errors} />
                          <Button
                            type="dashed"
                            icon={
                              <span aria-hidden="true">
                                <PlusOutlined />
                              </span>
                            }
                            onClick={() => add({model_id: '', upstream_model_id: ''})}>
                            手动添加模型
                          </Button>
                        </>
                      )}
                    </Form.List>
                  </Flex>
                ),
              },
              {
                key: 'strategy',
                label: '策略',
                forceRender: true,
                children: (
                  <Flex vertical gap={token.marginLG}>
                    <Typography.Title level={5} style={{marginBottom: 0}}>
                      重试策略
                    </Typography.Title>
                    <Flex gap={token.marginLG}>
                      <Form.Item
                        name={['retry_policy', 'max_retries']}
                        label="最大重试次数"
                        extra="不含首次请求；负值由服务端收敛为 0。"
                        rules={[{required: true, message: '请输入最大重试次数'}]}>
                        <InputNumber min={0} precision={0} style={{width: 160}} />
                      </Form.Item>
                      <Form.Item
                        name={['retry_policy', 'timeout_ms']}
                        label="请求超时（毫秒）"
                        extra="请求超时由网关与模型同步实时消费；有效范围 1000–120000 毫秒，越界值由服务端收敛，默认 120000 毫秒。"
                        rules={[{required: true, message: '请输入请求超时'}]}>
                        <InputNumber min={1} precision={0} step={1000} style={{width: 180}} />
                      </Form.Item>
                    </Flex>
                    <Form.Item
                      name="protocol"
                      label="转发协议"
                      rules={[{required: true, message: '请选择转发协议'}]}>
                      <Select
                        options={[
                          {value: 'openai', label: 'OpenAI 兼容'},
                          {value: 'anthropic', label: 'Anthropic'},
                        ]}
                      />
                    </Form.Item>
                    <ParamMappingFields
                      ref={mappingRef}
                      passthroughFields={mapping.passthroughFields}
                      rename={mapping.rename}
                      onChange={setMapping}
                      disabled={saving}
                    />
                  </Flex>
                ),
              },
            ]}
          />
          {draft && <ChangeSummary rows={currentRows} />}
        </Form>
      </DetailDrawer>
      <ConfirmChange
        open={pending !== null}
        title={pending?.title ?? ''}
        diffRows={pending?.rows}
        impact={pending?.impact}
        onConfirm={confirmPending}
        onCancel={cancelPending}
      />
    </>
  );
}

function toDrawerValues(channel: Channel): ChannelDrawerValues {
  return {
    name: channel.name,
    provider: channel.provider,
    base_url: channel.base_url,
    priority: channel.priority,
    weight: channel.weight,
    api_key: '',
    retry_policy: {
      max_retries: channel.retry_policy?.max_retries ?? DEFAULT_RETRY.max_retries,
      timeout_ms: channel.retry_policy?.timeout_ms ?? DEFAULT_RETRY.timeout_ms,
    },
    protocol: channel.param_mapping?.protocol ?? 'openai',
    model_catalog: (channel.model_catalog ?? []).map(entry => ({...entry})),
  };
}

function toMappingValue(channel: Channel): ParamMappingFieldsValue {
  const mapping = channel.param_mapping;
  return {
    passthroughFields:
      mapping?.passthrough_fields && mapping.passthrough_fields.length > 0
        ? [...mapping.passthrough_fields]
        : [...DEFAULT_PASSTHROUGH],
    rename: Object.entries(mapping?.rename ?? {}).map(([source, target]) => ({source, target})),
  };
}

function buildPatch(
  channel: Channel,
  values: ChannelDrawerValues,
  mapping: ParamMappingFieldsValue,
): ChannelPatchRequest {
  const before = toDrawerValues(channel);
  const beforeMapping = toMappingValue(channel);
  const patch: ChannelPatchRequest = {};

  setIfChanged(patch, 'name', before.name, values.name?.trim());
  setIfChanged(patch, 'provider', before.provider, values.provider?.trim());
  setIfChanged(patch, 'base_url', before.base_url, values.base_url?.trim());
  setIfChanged(patch, 'priority', before.priority, values.priority);
  setIfChanged(patch, 'weight', before.weight, values.weight);

  const retryChanged =
    before.retry_policy.max_retries !== values.retry_policy?.max_retries ||
    before.retry_policy.timeout_ms !== values.retry_policy?.timeout_ms;
  if (retryChanged) {
    patch.retry_policy = {
      max_retries:
        before.retry_policy.max_retries === values.retry_policy?.max_retries
          ? null
          : values.retry_policy?.max_retries ?? null,
      timeout_ms:
        before.retry_policy.timeout_ms === values.retry_policy?.timeout_ms
          ? null
          : values.retry_policy?.timeout_ms ?? null,
    };
  }

  const rename = toRenameRecord(mapping.rename);
  const mappingChanged =
    !sameStrings(beforeMapping.passthroughFields, mapping.passthroughFields) ||
    !sameRows(beforeMapping.rename, mapping.rename) ||
    before.protocol !== values.protocol;
  if (mappingChanged) {
    patch.param_mapping = {
      passthrough_fields: sameStrings(beforeMapping.passthroughFields, mapping.passthroughFields)
        ? null
        : mapping.passthroughFields.map(field => field.trim()).filter(Boolean),
      rename: sameRows(beforeMapping.rename, mapping.rename) ? null : rename,
      protocol: before.protocol === values.protocol ? null : values.protocol,
    };
  }

  const catalog = toCatalogEntries(values.model_catalog);
  if (!sameCatalog(before.model_catalog, catalog)) {
    patch.model_catalog = catalog.map(entry => ({
      model_id: entry.model_id.trim(),
      upstream_model_id: entry.upstream_model_id.trim(),
    }));
  }
  if (values.api_key?.trim()) {
    patch.api_key = values.api_key;
  }
  return patch;
}

function buildDiffRows(
  channel: Channel,
  values: ChannelDrawerValues,
  mapping: ParamMappingFieldsValue,
): DiffRow[] {
  const patch = buildPatch(channel, values, mapping);
  const before = toDrawerValues(channel);
  const rows: DiffRow[] = [];
  if (patch.name !== undefined) rows.push({field: '名称', before: before.name, after: patch.name});
  if (patch.provider !== undefined)
    rows.push({field: '供应商', before: before.provider, after: patch.provider});
  if (patch.base_url !== undefined)
    rows.push({field: 'API 地址', before: before.base_url, after: patch.base_url});
  if (patch.priority !== undefined)
    rows.push({field: '优先级', before: before.priority, after: patch.priority});
  if (patch.weight !== undefined)
    rows.push({field: '权重', before: before.weight, after: patch.weight});
  if (patch.api_key)
    rows.push({
      field: 'API 密钥',
      before: channel.api_key_configured ? '已配置（不回显）' : '未配置（不回显）',
      after: '轮换为新密钥（不回显）',
    });
  if (patch.retry_policy) {
    rows.push({
      field: '重试策略',
      before: `${before.retry_policy.max_retries} 次 / ${before.retry_policy.timeout_ms}ms`,
      after: `${values.retry_policy.max_retries ?? '保持不变'} 次 / ${
        values.retry_policy.timeout_ms ?? '保持不变'
      }ms`,
    });
  }
  if (patch.param_mapping) {
    if (patch.param_mapping.protocol) {
      rows.push({field: '转发协议', before: before.protocol, after: patch.param_mapping.protocol});
    }
    if (patch.param_mapping.passthrough_fields) {
      rows.push({
        field: '透传字段',
        before: toMappingValue(channel).passthroughFields.join('、'),
        after: patch.param_mapping.passthrough_fields.join('、'),
      });
    }
    if (patch.param_mapping.rename) {
      rows.push({
        field: '原生字段映射',
        before: renameSummary(toMappingValue(channel).rename),
        after: renameSummary(mapping.rename),
      });
    }
  }
  if (patch.model_catalog) {
    rows.push({
      field: '模型目录',
      before: `${before.model_catalog.length} 个模型`,
      after: `${patch.model_catalog.length} 个模型`,
    });
  }
  return rows;
}

function ChangeSummary({rows}: {rows: DiffRow[]}) {
  const {token} = theme.useToken();
  return (
    <Alert
      type="info"
      showIcon
      title="变更摘要"
      description={
        rows.length === 0 ? (
          '尚未修改配置。'
        ) : (
          <Flex vertical gap={token.marginXS}>
            {rows.map(row => (
              <Typography.Text key={row.field}>
                <Typography.Text strong>{row.field}：</Typography.Text>
                {String(row.before ?? '—')} → {String(row.after ?? '—')}
              </Typography.Text>
            ))}
          </Flex>
        )
      }
      style={{marginTop: token.marginLG}}
    />
  );
}

function setIfChanged<K extends keyof ChannelPatchRequest>(
  patch: ChannelPatchRequest,
  key: K,
  before: ChannelPatchRequest[K],
  after: ChannelPatchRequest[K],
) {
  if (before !== after) {
    patch[key] = after;
  }
}

function isHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
      !/^https?:\/\/[^/?#]*@/i.test(value) &&
      !value.includes('?') &&
      !value.includes('#')
    );
  } catch {
    return false;
  }
}

function isHeaderSafeApiKey(value: string) {
  return value === value.trim() && /^[\x20-\x7e]+$/.test(value);
}

function toCatalogEntries(value: unknown): CatalogEntry[] {
  const entries = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value)
      : [];
  return entries.filter(entry => entry && typeof entry === 'object') as CatalogEntry[];
}

function toRenameRecord(rows: ParamRenameRow[]) {
  return Object.fromEntries(
    rows.filter(row => row.source.trim() && row.target.trim()).map(row => [row.source.trim(), row.target.trim()]),
  );
}

function renameSummary(rows: ParamRenameRow[]) {
  return rows.length > 0
    ? rows.map(row => `${row.source} → ${row.target}`).join('；')
    : '无映射';
}

function sameStrings(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameRows(left: ParamRenameRow[], right: ParamRenameRow[]) {
  return (
    left.length === right.length &&
    left.every(
      (row, index) => row.source === right[index]?.source && row.target === right[index]?.target,
    )
  );
}

function sameCatalog(left: CatalogEntry[], right: CatalogEntry[]) {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.model_id === right[index]?.model_id &&
        entry.upstream_model_id === right[index]?.upstream_model_id,
    )
  );
}
