import {useQuery} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Flex,
  Input,
  Space,
  Steps,
  Typography,
  theme,
} from 'antd';
import {useEffect, useState} from 'react';
import {
  createChannel,
  listChannelPresets,
  patchChannel,
  preflightChannel,
  probeChannel,
  removeChannelModel,
  updateChannelModel,
  type CatalogEntry,
  type Channel,
  type ChannelPatchRequest,
  type ChannelProtocol,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';
import DetailDrawer from '@/components/DetailDrawer';
import ModelIcon from '@/components/ModelIcon';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import StatusTag from '@/components/StatusTag';
import ChannelConnectionForm from './ChannelConnectionForm';
import ModelPicker from './ModelPicker';
import ProviderCards from './ProviderCards';
import {
  ADDED_COLUMNS,
  ADDED_LIST_HEIGHT,
  CHANNEL_CONTENT_WIDTH,
  CHANNEL_DRAWER_WIDTH,
} from './channelLayout';

export interface ChannelSetupDrawerProps {
  open: boolean;
  channel: Channel | null;
  onClose: () => void;
  onSaved: (channel: Channel) => void;
}

export default function ChannelSetupDrawer({
  open,
  channel,
  onClose,
  onSaved,
}: ChannelSetupDrawerProps) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const [currentChannel, setCurrentChannel] = useState<Channel | null>(channel);
  const [editing, setEditing] = useState(Boolean(channel));
  const [step, setStep] = useState(channel ? 2 : 0);
  const [provider, setProvider] = useState<string | null>(null);
  const [connectionEditing, setConnectionEditing] = useState(false);
  const [upstreamDrafts, setUpstreamDrafts] = useState<Record<string, string>>({});
  const [savingModel, setSavingModel] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [statusPending, setStatusPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const presets = useQuery({
    queryKey: ['channel-presets'],
    queryFn: listChannelPresets,
    enabled: open && !editing,
  });

  useEffect(() => {
    if (!open) {
      return;
    }
    setCurrentChannel(channel);
    setEditing(Boolean(channel));
    setStep(channel ? 2 : 0);
    setProvider(null);
    setConnectionEditing(false);
    setError(null);
    setSavingModel(null);
    setProbing(false);
    setStatusPending(false);
  }, [open]);

  useEffect(() => {
    if (!currentChannel) {
      setUpstreamDrafts({});
      return;
    }
    setUpstreamDrafts(
      Object.fromEntries(
        currentChannel.model_catalog.map(entry => [entry.model_id, entry.upstream_model_id]),
      ),
    );
  }, [currentChannel?.model_catalog]);

  const close = () => {
    setConnectionEditing(false);
    setError(null);
    onClose();
  };

  const created = async (body: Parameters<typeof createChannel>[0]) => {
    const next = await createChannel(body);
    setCurrentChannel(next);
    setStep(2);
    setError(null);
    onSaved(next);
    return next;
  };

  const saveConnection = async (id: string, patch: ChannelPatchRequest) => {
    const next = await patchChannel(id, patch);
    setCurrentChannel(next);
    setError(null);
    onSaved(next);
    return next;
  };

  const modelsAdded = (models: CatalogEntry[]) => {
    if (!currentChannel) {
      return;
    }
    const known = new Set(currentChannel.model_catalog.map(entry => entry.model_id));
    const additions = models.filter(model => {
      if (known.has(model.model_id)) {
        return false;
      }
      known.add(model.model_id);
      return true;
    });
    const modelCatalog = [...currentChannel.model_catalog, ...additions];
    const next = {...currentChannel, model_catalog: modelCatalog, model_count: modelCatalog.length};
    setCurrentChannel(next);
    onSaved(next);
  };

  const saveUpstream = async (entry: CatalogEntry) => {
    if (!currentChannel) {
      return;
    }
    const upstreamModelId = upstreamDrafts[entry.model_id]?.trim() ?? '';
    if (!upstreamModelId || upstreamModelId === entry.upstream_model_id) {
      return;
    }
    setSavingModel(entry.model_id);
    setError(null);
    try {
      const next = await updateChannelModel(currentChannel.id, entry.model_id, {
        upstream_model_id: upstreamModelId,
      });
      setCurrentChannel(next);
      onSaved(next);
      message.success('上游模型 ID 已更新');
    } catch (cause) {
      setError(formatFailure(cause, '上游模型 ID 更新失败，请稍后重试'));
    } finally {
      setSavingModel(null);
    }
  };

  const removeModel = async (entry: CatalogEntry) => {
    if (!currentChannel) {
      return;
    }
    setSavingModel(entry.model_id);
    setError(null);
    try {
      await removeChannelModel(currentChannel.id, entry.model_id);
      const modelCatalog = currentChannel.model_catalog.filter(model => model.model_id !== entry.model_id);
      const next = {...currentChannel, model_catalog: modelCatalog, model_count: modelCatalog.length};
      setCurrentChannel(next);
      onSaved(next);
      message.success('渠道模型已移除');
    } catch (cause) {
      setError(formatFailure(cause, '渠道模型移除失败，请稍后重试'));
    } finally {
      setSavingModel(null);
    }
  };

  const probe = async () => {
    if (!currentChannel) {
      return;
    }
    setProbing(true);
    setError(null);
    try {
      const result = await probeChannel(currentChannel.id);
      const next: Channel = {
        ...currentChannel,
        last_probe_at: result.checked_at,
        last_probe_ok: result.ok,
        last_probe_http_status: result.http_status,
        last_probe_latency_ms: result.latency_ms,
      };
      setCurrentChannel(next);
      onSaved(next);
      message.success(result.ok ? '渠道探活成功' : '渠道探活失败');
    } catch (cause) {
      setError(formatFailure(cause, '渠道探活失败，请稍后重试'));
    } finally {
      setProbing(false);
    }
  };

  const toggleStatus = async () => {
    if (!currentChannel) {
      return;
    }
    const status = currentChannel.status === 'active' ? 'disabled' : 'active';
    setStatusPending(true);
    setError(null);
    try {
      const next = await patchChannel(currentChannel.id, {status});
      setCurrentChannel(next);
      onSaved(next);
      message.success(status === 'active' ? '渠道已启用' : '渠道已停用');
    } catch (cause) {
      setError(formatFailure(cause, '渠道状态更新失败，请稍后重试'));
    } finally {
      setStatusPending(false);
    }
  };

  const footer = (
    <Space wrap>
      <Button autoInsertSpace={false} onClick={close}>
        {!editing && currentChannel && step === 2 ? '完成' : '关闭'}
      </Button>
      {!editing && step === 0 && (
        <Button type="primary" disabled={!provider || presets.isLoading} onClick={() => setStep(1)}>
          下一步
        </Button>
      )}
      {!editing && step === 1 && (
        <Button onClick={() => setStep(0)}>上一步</Button>
      )}
    </Space>
  );

  return (
    <DetailDrawer
      open={open}
      title={
        editing && currentChannel
          ? `管理渠道 · ${currentChannel.name}`
          : currentChannel
            ? '添加渠道模型'
            : '新建模型渠道'
      }
      width={CHANNEL_DRAWER_WIDTH}
      onClose={close}
      footer={footer}>
      <Flex vertical gap={token.marginLG}>
        <Steps
          size="small"
          current={editing ? 2 : step}
          items={[
            {title: '选择供应商'},
            {title: '配置连接'},
            {title: '添加渠道模型'},
          ]}
        />
        {error && (
          <Alert
            type="error"
            showIcon
            closable
            title={error}
            onClose={() => setError(null)}
          />
        )}
        {!editing && step === 0 && (
          <Flex vertical gap={token.marginMD}>
            <Typography.Title level={5} style={{marginBottom: 0}}>
              选择供应商
            </Typography.Title>
            {presets.isError && (
              <Alert
                type="error"
                showIcon
                title="供应商预设加载失败，请刷新页面后重试或选择自定义渠道。"
              />
            )}
            <ProviderCards
              value={provider}
              onChange={setProvider}
              presets={presets.data}
              loading={presets.isLoading}
            />
          </Flex>
        )}
        {!editing && step === 1 && provider && (
          <ChannelConnectionForm
            key={provider}
            provider={provider}
            onPreflight={preflightChannel}
            onCreate={created}
          />
        )}
        {step === 2 && currentChannel && (
          <Flex vertical gap={token.marginLG}>
            {!editing && (
              <Alert
                type="success"
                showIcon
                title="渠道已创建，可继续添加模型；中途关闭后渠道会保留并标记为待完善。"
              />
            )}
            {editing && (
              <Flex vertical gap={token.marginMD}>
                <ConnectionSummary channel={currentChannel} />
                <Space wrap>
                  <Button onClick={() => setConnectionEditing(previous => !previous)}>
                    {connectionEditing ? '收起连接编辑' : '编辑连接'}
                  </Button>
                  <Button loading={probing} onClick={probe}>
                    探活
                  </Button>
                  <Button
                    danger={currentChannel.status === 'active'}
                    loading={statusPending}
                    onClick={toggleStatus}>
                    {currentChannel.status === 'active' ? '停用渠道' : '启用渠道'}
                  </Button>
                </Space>
                {connectionEditing && (
                  <ChannelConnectionForm
                    key={`${currentChannel.id}-${connectionEditing}`}
                    channel={currentChannel}
                    provider={currentChannel.provider}
                    onPreflight={preflightChannel}
                    onCreate={created}
                    onSave={saveConnection}
                  />
                )}
              </Flex>
            )}
            <Typography.Title level={5} style={{marginBottom: 0}}>
              渠道模型
            </Typography.Title>
            <ModelPicker
              key={currentChannel.id}
              channelId={currentChannel.id}
              iconUrl={currentChannel.icon_url}
              onAdded={modelsAdded}
            />
            <Typography.Title level={5} style={{marginBottom: 0}}>
              已添加模型
            </Typography.Title>
            <DataTable<CatalogEntry>
              rowKey="model_id"
              size="compact"
              pagination={false}
              emptyText="尚未添加渠道模型"
              dataSource={currentChannel.model_catalog}
              scroll={{x: CHANNEL_CONTENT_WIDTH, y: ADDED_LIST_HEIGHT}}
              columns={[
                {
                  title: '平台模型 ID',
                  key: 'model_id',
                  width: ADDED_COLUMNS.platformId,
                  render: (_, entry) => (
                    <Flex align="center" gap={token.marginXS}>
                      <ModelIcon
                        iconUrl={currentChannel.icon_url}
                        size={20}
                      />
                      <Input
                        aria-label={`平台模型 ID ${entry.model_id}`}
                        value={entry.model_id}
                        readOnly
                      />
                    </Flex>
                  ),
                },
                {
                  title: '上游模型 ID',
                  key: 'upstream_model_id',
                  width: ADDED_COLUMNS.upstream,
                  render: (_, entry) => (
                    <Input
                      aria-label={`上游模型 ID ${entry.model_id}`}
                      value={upstreamDrafts[entry.model_id] ?? entry.upstream_model_id}
                      disabled={savingModel === entry.model_id}
                      onChange={event =>
                        setUpstreamDrafts(previous => ({
                          ...previous,
                          [entry.model_id]: event.target.value,
                        }))
                      }
                    />
                  ),
                },
                {
                  title: '操作',
                  key: 'actions',
                  width: ADDED_COLUMNS.actions,
                  render: (_, entry) => (
                    <Space>
                      <Button
                        type="link"
                        loading={savingModel === entry.model_id}
                        disabled={
                          !upstreamDrafts[entry.model_id]?.trim() ||
                          upstreamDrafts[entry.model_id] === entry.upstream_model_id
                        }
                        onClick={() => saveUpstream(entry)}>
                        保存上游 ID
                      </Button>
                      <Button
                        type="link"
                        danger
                        aria-label={`移除模型 ${entry.model_id}`}
                        disabled={savingModel === entry.model_id}
                        onClick={() => removeModel(entry)}>
                        移除模型
                      </Button>
                    </Space>
                  ),
                },
              ]}
            />
          </Flex>
        )}
      </Flex>
    </DetailDrawer>
  );
}

function ConnectionSummary({channel}: {channel: Channel}) {
  return (
    <Descriptions
      size="small"
      column={1}
      items={[
        {key: 'name', label: '渠道名称', children: channel.name},
        {
          key: 'provider',
          label: '供应商',
          children: (
            <Flex align="center" gap={8}>
              <ModelIcon
                iconUrl={channel.icon_url}
                size={20}
              />
              <span>{channel.provider_label || channel.provider}</span>
            </Flex>
          ),
        },
        {
          key: 'url',
          label: 'API 地址',
          children: channel.custom_base_url ?? '由模型适配器提供',
        },
        {
          key: 'protocol',
          label: '连接协议',
          children: channel.custom_protocol ? protocolLabel(channel.custom_protocol) : '由模型适配器提供',
        },
        {
          key: 'key',
          label: 'API 密钥',
          children: (
            <SecretConfiguredTag configured={channel.api_key_configured} updatedAt={channel.updated_at} />
          ),
        },
        {
          key: 'status',
          label: '状态',
          children: (
            <StatusTag
              status={channel.status}
              label={channel.status === 'active' ? '已启用' : '已停用'}
            />
          ),
        },
      ]}
    />
  );
}

function protocolLabel(protocol: ChannelProtocol) {
  return protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容';
}

function formatFailure(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
