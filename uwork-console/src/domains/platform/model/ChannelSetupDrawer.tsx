import {useQuery} from '@tanstack/react-query';
import {EditOutlined} from '@ant-design/icons';
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Flex,
  Input,
  Modal,
  Select,
  Space,
  Steps,
  Tabs,
  Typography,
  theme,
} from 'antd';
import {useEffect, useState} from 'react';
import {
  createChannel,
  listChannelPresets,
  listAdminModels,
  patchChannel,
  preflightChannel,
  probeChannel,
  removeChannelModel,
  updateChannelModel,
  type CatalogEntry,
  type Channel,
  type ChannelPatchRequest,
  type ChannelProtocol,
  type ModelCapability,
} from '@/api/model';
import {ApiRequestError, formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';
import DetailDrawer from '@/components/DetailDrawer';
import ModelIcon from '@/components/ModelIcon';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import StatusTag from '@/components/StatusTag';
import ChannelConnectionForm from './ChannelConnectionForm';
import ModelPicker from './ModelPicker';
import ModelResyncButton from './ModelResyncButton';
import ThinkingOverrideCell from './ThinkingOverrideCell';
import WindowOverrideCell from './WindowOverrideCell';
import ProviderCards from './ProviderCards';
import {MODEL_CAPABILITY_OPTIONS} from './modelCapabilities';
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
  const snapshots = useQuery({
    queryKey: ['channel-model-snapshots', currentChannel?.id],
    queryFn: listAdminModels,
    enabled: open && Boolean(currentChannel),
  });
  const snapshotOf = (modelId: string) => snapshots.data?.find(model => model.model_id === modelId);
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
    // 与服务端同一幂等口径：目录中已有同一上游模型 ID 即视为已添加（含改过上游 ID 的条目）
    const known = new Set(currentChannel.model_catalog.map(entry => entry.upstream_model_id));
    const additions = models.filter(model => {
      if (known.has(model.upstream_model_id)) {
        return false;
      }
      known.add(model.upstream_model_id);
      return true;
    });
    void snapshots.refetch();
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
      // 失败后输入框回到已保存值，避免未落库的草稿看起来像已生效。
      setUpstreamDrafts(previous => ({...previous, [entry.model_id]: entry.upstream_model_id}));
      setError(formatFailure(cause, '上游模型 ID 更新失败，请稍后重试'));
    } finally {
      setSavingModel(null);
    }
  };

  const commitUpstream = (entry: CatalogEntry) => {
    const draft = upstreamDrafts[entry.model_id];
    if (draft === undefined || !draft.trim()) {
      setUpstreamDrafts(previous => ({...previous, [entry.model_id]: entry.upstream_model_id}));
      return;
    }
    void saveUpstream(entry);
  };

  const saveCapabilities = async (entry: CatalogEntry, capabilities: ModelCapability[]) => {
    if (!currentChannel) {
      return;
    }
    setSavingModel(entry.model_id);
    setError(null);
    try {
      const next = await updateChannelModel(currentChannel.id, entry.model_id, {capabilities});
      setCurrentChannel(next);
      onSaved(next);
      await snapshots.refetch();
    } catch (cause) {
      setError(formatFailure(cause, '能力标签更新失败，请稍后重试'));
    } finally {
      setSavingModel(null);
    }
  };

  const saveWindow = async (entry: CatalogEntry, field: 'context_window' | 'max_output_tokens', value: number | null) => {
    if (!currentChannel) return false;
    setSavingModel(entry.model_id);
    setError(null);
    try {
      const next = await updateChannelModel(currentChannel.id, entry.model_id, {[field]: value});
      setCurrentChannel(next);
      onSaved(next);
      await snapshots.refetch();
      return true;
    } catch (cause) {
      setError(formatFailure(cause, '窗口更新失败'));
      return false;
    } finally {
      setSavingModel(null);
    }
  };

  const saveThinking = async (entry: CatalogEntry, patch: {thinking_levels?: string[] | null}) => {
    if (!currentChannel) return false;
    setSavingModel(entry.model_id);
    setError(null);
    try {
      await updateChannelModel(currentChannel.id, entry.model_id, patch);
      await snapshots.refetch();
      return true;
    } catch (cause) {
      setError(formatFailure(cause, '思考档位更新失败'));
      return false;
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
      <Flex vertical gap={token.marginLG} style={{height: '100%', minHeight: 0}}>
        {!editing && (
          <Steps
            size="small"
            current={step}
            items={[
              {title: '选择供应商'},
              {title: '配置连接'},
              {title: '添加渠道模型'},
            ]}
          />
        )}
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
          <Flex vertical gap={token.marginLG} className="channel-models-fill">
            {!editing && (
              <Alert
                type="success"
                showIcon
                title="渠道已创建，可继续添加模型；中途关闭后渠道会保留并标记为待完善。"
              />
            )}
            {editing && (
              <ConnectionCard
                channel={currentChannel}
                probing={probing}
                statusPending={statusPending}
                onProbe={probe}
                onToggleStatus={toggleStatus}
                onEdit={() => setConnectionEditing(true)}
              />
            )}
            <Tabs
              className="channel-models-tabs"
              defaultActiveKey="added"
              items={[
                {
                  key: 'added',
                  label: '已添加模型',
                  children: (
                    <div className="channel-model-list-fill">
                      <Flex gap="small" wrap>
                        <ModelResyncButton channelId={currentChannel.id} disabled={currentChannel.model_catalog.length === 0 || savingModel !== null}
                          onSynced={() => void snapshots.refetch()} />
                        {snapshots.isError && <Typography.Text type="danger">{formatFailure(snapshots.error, '快照读取失败')}</Typography.Text>}
                      </Flex>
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
                                onBlur={() => commitUpstream(entry)}
                                onPressEnter={event => event.currentTarget.blur()}
                              />
                            ),
                          },
                          {
                            title: '能力',
                            key: 'capability',
                            width: ADDED_COLUMNS.capability,
                            render: (_, entry) => (
                              <Space orientation="vertical" size={0} style={{width: '100%'}}>
                                <Select<ModelCapability[]>
                                  aria-label={`能力 ${entry.model_id}`} mode="multiple" size="small"
                                  value={entry.capabilities?.length ? entry.capabilities : snapshotOf(entry.model_id)?.capabilities ?? []}
                                  disabled={savingModel === entry.model_id || snapshots.isFetching}
                                  onChange={capabilities => void saveCapabilities(entry, capabilities)}
                                  options={MODEL_CAPABILITY_OPTIONS} maxTagCount={2} placeholder="上游未提供" style={{width: '100%'}}
                                />
                                <Typography.Text type="secondary">{entry.capabilities?.length ? '运营维护' : snapshotOf(entry.model_id)?.capabilities == null ? '上游未提供' : '上游同步'}</Typography.Text>
                              </Space>
                            ),
                          },
                          {
                            title: '上下文窗口', key: 'context_window', width: ADDED_COLUMNS.context,
                            render: (_, entry) => <WindowOverrideCell label={`上下文窗口 ${entry.model_id}`}
                              value={snapshotOf(entry.model_id)?.context_window ?? null}
                              source={snapshotOf(entry.model_id)?.field_sources?.context_window}
                              disabled={savingModel !== null || snapshots.isFetching}
                              onSave={value => saveWindow(entry, 'context_window', value)} />,
                          },
                          {
                            title: '最大输出', key: 'max_output_tokens', width: ADDED_COLUMNS.output,
                            render: (_, entry) => <WindowOverrideCell label={`最大输出 ${entry.model_id}`}
                              value={snapshotOf(entry.model_id)?.max_output_tokens ?? null}
                              source={snapshotOf(entry.model_id)?.field_sources?.max_output_tokens}
                              disabled={savingModel !== null || snapshots.isFetching}
                              onSave={value => saveWindow(entry, 'max_output_tokens', value)} />,
                          },
                          {
                            title: '思考档位', key: 'thinking', width: ADDED_COLUMNS.thinking,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              return <ThinkingOverrideCell modelId={entry.model_id}
                                thinkingLevels={snapshot?.thinking_levels ?? null}
                                levelsSource={snapshot?.field_sources?.thinking_levels}
                                defaultLevel={snapshot?.default_level ?? null}
                                hint={snapshot?.thinking_levels_hint ?? null}
                                disabled={savingModel !== null || snapshots.isFetching}
                                onSaveLevels={levels => saveThinking(entry, {thinking_levels: levels})}
                                onFollowPreset={() => saveThinking(entry, {thinking_levels: null})} />;
                            },
                          },
                          {
                            title: '操作',
                            key: 'actions',
                            width: ADDED_COLUMNS.actions,
                            render: (_, entry) => (
                              <Button
                                type="link"
                                danger
                                aria-label={`移除模型 ${entry.model_id}`}
                                disabled={savingModel === entry.model_id}
                                onClick={() => removeModel(entry)}>
                                移除模型
                              </Button>
                            ),
                          },
                        ]}
                      />
                    </div>
                  ),
                },
                {
                  key: 'all',
                  label: '所有可用模型',
                  children: (
                    <ModelPicker
                      key={currentChannel.id}
                      channelId={currentChannel.id}
                      provider={currentChannel.provider}
                      iconUrl={currentChannel.icon_url}
                      onAdded={modelsAdded}
                    />
                  ),
                },
              ]}
            />
          </Flex>
        )}
      </Flex>
      {editing && currentChannel && (
        <Modal
          open={connectionEditing}
          title="编辑连接"
          width={560}
          footer={null}
          destroyOnHidden
          onCancel={() => setConnectionEditing(false)}>
          <ChannelConnectionForm
            key={`${currentChannel.id}-${connectionEditing}`}
            channel={currentChannel}
            provider={currentChannel.provider}
            onPreflight={preflightChannel}
            onCreate={created}
            onSave={saveConnection}
            onSaved={() => setConnectionEditing(false)}
          />
        </Modal>
      )}
    </DetailDrawer>
  );
}

function ConnectionCard({
  channel,
  probing,
  statusPending,
  onProbe,
  onToggleStatus,
  onEdit,
}: {
  channel: Channel;
  probing: boolean;
  statusPending: boolean;
  onProbe: () => void;
  onToggleStatus: () => void;
  onEdit: () => void;
}) {
  const {token} = theme.useToken();
  return (
    <Card size="small">
      <Flex justify="space-between" align="flex-start" gap={token.marginSM}>
        <Descriptions
          size="small"
          column={2}
          style={{flex: 1}}
          items={[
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
              children: (
                <Flex vertical gap={2}>
                  <Typography.Text>{channel.base_url ?? channel.custom_base_url ?? '—'}</Typography.Text>
                  {channel.custom_protocol && (
                    <Typography.Text type="secondary">{protocolLabel(channel.custom_protocol)}</Typography.Text>
                  )}
                </Flex>
              ),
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
        <Button type="text" aria-label="编辑连接" icon={<EditOutlined />} onClick={onEdit} />
      </Flex>
      <Space wrap style={{marginTop: token.marginMD}}>
        <Button loading={probing} onClick={onProbe}>
          探活
        </Button>
        <Button
          danger={channel.status === 'active'}
          loading={statusPending}
          onClick={onToggleStatus}>
          {channel.status === 'active' ? '停用渠道' : '启用渠道'}
        </Button>
      </Space>
    </Card>
  );
}

function protocolLabel(protocol: ChannelProtocol) {
  return protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容';
}

/**
 * 抽屉内失败文案：标准错误体展示 detail／code／trace_id；错误体既无 code 也无 trace_id
 *（空体、HTML、容器或框架默认错误 JSON）时才补 HTTP 状态码，避免只剩固定提示。
 */
function formatFailure(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const nonStandardStatus =
    cause instanceof ApiRequestError &&
    cause.problem.status > 0 &&
    !cause.problem.code &&
    !cause.problem.trace_id
      ? cause.problem.status
      : undefined;
  const metadata = [
    failure.code,
    nonStandardStatus ? `HTTP ${nonStandardStatus}` : undefined,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
