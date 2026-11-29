import {Alert, App, Button, Flex, Form, Input, Select, Space, theme} from 'antd';
import {useState} from 'react';
import {
  type Channel,
  type ChannelCreateRequest,
  type ChannelPatchRequest,
  type ChannelPreflightRequest,
  type ChannelProtocol,
  type ProbeResult,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import {FormGrid, FormGridFull} from '@/components/FormGrid';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import {CUSTOM_PROVIDER} from './ProviderCards';

export interface ChannelConnectionFormProps {
  provider: string;
  channel?: Channel | null;
  onPreflight: (body: ChannelPreflightRequest) => Promise<ProbeResult>;
  onCreate: (body: ChannelCreateRequest) => Promise<Channel>;
  onSave?: (id: string, body: ChannelPatchRequest) => Promise<Channel>;
}

interface ConnectionValues {
  name: string;
  provider?: string;
  custom_base_url?: string;
  custom_protocol?: ChannelProtocol;
  api_key: string;
}

export default function ChannelConnectionForm({
  provider,
  channel = null,
  onPreflight,
  onCreate,
  onSave,
}: ChannelConnectionFormProps) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const [form] = Form.useForm<ConnectionValues>();
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preflightOk, setPreflightOk] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const custom = channel
    ? Boolean(channel.custom_base_url || channel.custom_protocol)
    : provider === CUSTOM_PROVIDER;
  const watchedBaseUrl = Form.useWatch('custom_base_url', form);
  const addressChanged = Boolean(
    channel?.custom_base_url &&
      typeof watchedBaseUrl === 'string' &&
      watchedBaseUrl.trim() !== channel.custom_base_url,
  );
  const editing = Boolean(channel);

  const preflight = async () => {
    let values: ConnectionValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const resolvedProvider = custom
      ? (channel?.provider ?? values.provider?.trim() ?? '')
      : provider;
    setTesting(true);
    setError(null);
    setPreflightOk(false);
    try {
      const result = await onPreflight({
        provider: resolvedProvider,
        api_key: values.api_key,
        ...(custom
          ? {
              custom_base_url: values.custom_base_url?.trim(),
              custom_protocol: values.custom_protocol,
            }
          : {}),
      });
      if (!result.ok) {
        setError('连接测试失败，请检查密钥或地址后重试');
        return;
      }
      setPreflightOk(true);
    } catch (cause) {
      setError(formatFailure(cause, '连接测试失败，请检查密钥或地址后重试'));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (values: ConnectionValues) => {
    setSaving(true);
    setError(null);
    setPreflightOk(false);
    try {
      if (!channel) {
        const body: ChannelCreateRequest = {
          name: values.name.trim(),
          provider: custom ? (values.provider?.trim() ?? '') : provider,
          api_key: values.api_key,
          ...(custom
            ? {
                custom_base_url: values.custom_base_url?.trim(),
                custom_protocol: values.custom_protocol,
              }
            : {}),
        };
        await onCreate(body);
        form.setFieldValue('api_key', '');
        return;
      }
      if (!onSave) {
        return;
      }
      const patch: ChannelPatchRequest = {};
      if (values.name.trim() !== channel.name) {
        patch.name = values.name.trim();
      }
      if (custom) {
        const baseUrl = values.custom_base_url?.trim() ?? '';
        if (baseUrl !== (channel.custom_base_url ?? '')) {
          patch.custom_base_url = baseUrl;
        }
        if (values.custom_protocol !== channel.custom_protocol) {
          patch.custom_protocol = values.custom_protocol;
        }
      }
      if (values.api_key) {
        patch.api_key = values.api_key;
      }
      if (Object.keys(patch).length === 0) {
        setError('没有需要保存的连接变更');
        return;
      }
      await onSave(channel.id, patch);
      form.setFieldValue('api_key', '');
      message.success('渠道连接已更新');
    } catch (cause) {
      setError(
        formatFailure(
          cause,
          editing ? '渠道连接保存失败，请稍后重试' : '渠道创建失败，请检查填写内容后重试',
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      disabled={testing || saving}
      preserve={false}
      initialValues={{
        name: channel?.name ?? '',
        provider: channel?.provider ?? '',
        custom_base_url: channel?.custom_base_url ?? '',
        custom_protocol: channel?.custom_protocol ?? 'openai',
        api_key: '',
      }}
      onValuesChange={() => {
        setPreflightOk(false);
        setError(null);
      }}
      onFinish={submit}>
      <Flex vertical gap={token.marginLG}>
        {editing && (
          <Alert
            type="info"
            showIcon
            title="API 密钥永不回显；留空表示不变更。修改自定义地址时必须同时提供新密钥。"
          />
        )}
        <FormGrid>
          {custom && !editing && (
            <Form.Item
              name="provider"
              label="供应商标识"
              extra="用于供应商成本价归属，例如 company-private"
              rules={[{required: true, whitespace: true, message: '请输入供应商标识'}]}>
              <Input placeholder="company-private" autoComplete="off" />
            </Form.Item>
          )}
          <Form.Item
            name="name"
            label="渠道名称"
            rules={[{required: true, whitespace: true, message: '请输入渠道名称'}]}>
            <Input autoComplete="off" />
          </Form.Item>
        </FormGrid>
        {custom && (
          <FormGrid>
            <FormGridFull>
              <Form.Item
                name="custom_base_url"
                label="API 地址"
                rules={[
                  {required: true, whitespace: true, message: '请输入 API 地址'},
                  {
                    validator: (_, value: string | undefined) =>
                      !value || isSafeHttpUrl(value)
                        ? Promise.resolve()
                        : Promise.reject(
                            new Error('请输入不含凭据、查询串或片段的合法 HTTP(S) 地址'),
                          ),
                  },
                ]}>
                <Input placeholder="https://api.example.com/v1" autoComplete="off" />
              </Form.Item>
            </FormGridFull>
            <Form.Item
              name="custom_protocol"
              label="连接协议"
              rules={[{required: true, message: '请选择连接协议'}]}>
              <Select
                aria-label="连接协议"
                options={[
                  {value: 'openai', label: 'OpenAI 兼容'},
                  {value: 'anthropic', label: 'Anthropic'},
                ]}
              />
            </Form.Item>
            {editing ? (
              <FormGridFull>
                <Form.Item
                  name="api_key"
                  label={editing ? 'API 密钥（留空则不变更）' : 'API 密钥'}
                  extra={
                    addressChanged
                      ? 'API 地址已修改，必须重新输入新密钥；旧密钥不会转发到新地址。'
                      : undefined
                  }
                  dependencies={['custom_base_url']}
                  rules={[
                    {
                      required: !editing,
                      whitespace: true,
                      message: '请输入 API 密钥',
                    },
                    {
                      validator: (_, value: string | undefined) => {
                        if (addressChanged && !value?.trim()) {
                          return Promise.reject(new Error('修改 API 地址必须重新输入 API 密钥'));
                        }
                        if (value && !isHeaderSafeApiKey(value)) {
                          return Promise.reject(new Error('API 密钥不能为空白或包含控制字符'));
                        }
                        return Promise.resolve();
                      },
                    },
                  ]}>
                  <Input.Password
                    autoComplete="new-password"
                    placeholder={editing ? '已配置——留空保持不变' : undefined}
                  />
                </Form.Item>
              </FormGridFull>
            ) : (
              <Form.Item
                name="api_key"
                label="API 密钥"
                dependencies={['custom_base_url']}
                rules={[
                  {
                    required: true,
                    whitespace: true,
                    message: '请输入 API 密钥',
                  },
                  {
                    validator: (_, value: string | undefined) => {
                      if (value && !isHeaderSafeApiKey(value)) {
                        return Promise.reject(new Error('API 密钥不能为空白或包含控制字符'));
                      }
                      return Promise.resolve();
                    },
                  },
                ]}>
                <Input.Password autoComplete="new-password" />
              </Form.Item>
            )}
          </FormGrid>
        )}
        {!custom && (
          <Form.Item
            name="api_key"
            label={editing ? 'API 密钥（留空则不变更）' : 'API 密钥'}
            extra={
              addressChanged
                ? 'API 地址已修改，必须重新输入新密钥；旧密钥不会转发到新地址。'
                : undefined
            }
            dependencies={['custom_base_url']}
            rules={[
              {
                required: !editing,
                whitespace: true,
                message: '请输入 API 密钥',
              },
              {
                validator: (_, value: string | undefined) => {
                  if (addressChanged && !value?.trim()) {
                    return Promise.reject(new Error('修改 API 地址必须重新输入 API 密钥'));
                  }
                  if (value && !isHeaderSafeApiKey(value)) {
                    return Promise.reject(new Error('API 密钥不能为空白或包含控制字符'));
                  }
                  return Promise.resolve();
                },
              },
            ]}>
            <Input.Password
              autoComplete="new-password"
              placeholder={editing ? '已配置——留空保持不变' : undefined}
            />
          </Form.Item>
        )}
        {editing && channel && (
          <SecretConfiguredTag configured={channel.api_key_configured} updatedAt={channel.updated_at} />
        )}
        {error && <Alert type="error" showIcon title={error} />}
        {preflightOk && <Alert type="success" showIcon title="连接测试通过" />}
        <Space wrap>
          {!editing && (
            <Button htmlType="button" loading={testing} onClick={preflight}>
              测试连接
            </Button>
          )}
          <Button type="primary" htmlType="submit" loading={saving}>
            {editing ? '保存连接变更' : '创建并添加模型'}
          </Button>
        </Space>
      </Flex>
    </Form>
  );
}

function formatFailure(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}

function isSafeHttpUrl(value: string) {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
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
