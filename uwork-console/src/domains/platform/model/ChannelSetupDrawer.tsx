import {useQuery} from '@tanstack/react-query';
import {EditOutlined, WarningOutlined} from '@ant-design/icons';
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
  Tooltip,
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
  type ChannelModelPatchRequest,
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
import {capabilityText, MODEL_CAPABILITY_OPTIONS} from './modelCapabilities';
import {thinkingLevelLabel, thinkingLevelsText} from './thinkingLevels';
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

interface ModelDraft {
  upstream_model_id?: string;
  capabilities?: ModelCapability[];
  context_window?: number | null;
  max_output_tokens?: number | null;
  embedding_dimensions?: number | null;
  thinking_levels?: string[] | null;
}

type ModelDrafts = Record<string, ModelDraft>;

interface PendingModelChange {
  entry: CatalogEntry;
  patch: ChannelModelPatchRequest;
  error?: string;
}

export default function ChannelSetupDrawer({
  open,
  channel,
  onClose,
  onSaved,
}: ChannelSetupDrawerProps) {
  const {message, modal} = App.useApp();
  const {token} = theme.useToken();
  const [currentChannel, setCurrentChannel] = useState<Channel | null>(channel);
  const [editing, setEditing] = useState(Boolean(channel));
  const [step, setStep] = useState(channel ? 2 : 0);
  const [provider, setProvider] = useState<string | null>(null);
  const [connectionEditing, setConnectionEditing] = useState(false);
  const [drafts, setDrafts] = useState<ModelDrafts>({});
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [savingModel, setSavingModel] = useState<string | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);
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
    setDrafts({});
    setEditingRowId(null);
    setError(null);
    setSavingModel(null);
    setSavingBatch(false);
    setProbing(false);
    setStatusPending(false);
  }, [open]);

  const updateDraft = (modelId: string, patch: Partial<ModelDraft>) => {
    setDrafts(previous => ({...previous, [modelId]: {...previous[modelId], ...patch}}));
  };

  const clearDraft = (modelId: string) => {
    setDrafts(previous => {
      if (!(modelId in previous)) return previous;
      const next = {...previous};
      delete next[modelId];
      return next;
    });
  };

  const buildPatch = (entry: CatalogEntry, draft: ModelDraft | undefined): PendingModelChange | null => {
    if (!draft) {
      return null;
    }
    const snapshot = snapshotOf(entry.model_id);
    const patch: ChannelModelPatchRequest = {};
    if (draft.upstream_model_id !== undefined) {
      const nextUpstream = draft.upstream_model_id.trim();
      if (!nextUpstream) {
        return {entry, patch, error: `上游模型 ID 不能为空：${entry.model_id}`};
      }
      if (nextUpstream !== entry.upstream_model_id) {
        patch.upstream_model_id = nextUpstream;
      }
    }
    if (draft.capabilities !== undefined) {
      const baseline = entry.capabilities ?? [];
      if (!sameStringSet(draft.capabilities, baseline)) {
        // 无运营覆盖且选成上游快照原样时不制造冗余覆盖
        const equalsUpstream = baseline.length === 0
          && sameStringSet(draft.capabilities, snapshot?.capabilities ?? []);
        if (!equalsUpstream) {
          patch.capabilities = draft.capabilities;
        }
      }
    }
    const sources = snapshot?.field_sources;
    if (draft.context_window !== undefined) {
      if (draft.context_window === null) {
        if (sources?.context_window === 'operator') {
          patch.context_window = null;
        }
      } else if (draft.context_window !== (snapshot?.context_window ?? null)) {
        patch.context_window = draft.context_window;
      }
    }
    if (draft.max_output_tokens !== undefined) {
      if (draft.max_output_tokens === null) {
        if (sources?.max_output_tokens === 'operator') {
          patch.max_output_tokens = null;
        }
      } else if (draft.max_output_tokens !== (snapshot?.max_output_tokens ?? null)) {
        patch.max_output_tokens = draft.max_output_tokens;
      }
    }
    if (draft.embedding_dimensions !== undefined) {
      if (draft.embedding_dimensions === null) {
        if (sources?.embedding_dimensions === 'operator') {
          patch.embedding_dimensions = null;
        }
      } else if (draft.embedding_dimensions !== (snapshot?.embedding_dimensions ?? null)) {
        patch.embedding_dimensions = draft.embedding_dimensions;
      }
    }
    if (draft.thinking_levels !== undefined) {
      if (draft.thinking_levels === null) {
        if (sources?.thinking_levels === 'operator') {
          patch.thinking_levels = null;
        }
      } else if (!sameStringSet(draft.thinking_levels, snapshot?.thinking_levels ?? [])) {
        patch.thinking_levels = draft.thinking_levels;
      }
    }
    return Object.keys(patch).length > 0 ? {entry, patch} : null;
  };

  const pendingChanges: PendingModelChange[] = (currentChannel?.model_catalog ?? [])
    .map(entry => buildPatch(entry, drafts[entry.model_id]))
    .filter((change): change is PendingModelChange => change !== null);
  const dirtyIds = new Set(pendingChanges.map(change => change.entry.model_id));

  const close = () => {
    if (savingBatch) {
      return;
    }
    if (pendingChanges.length > 0) {
      modal.confirm({
        title: '放弃未保存的修改？',
        content: '抽屉里有尚未保存的模型修改，关闭后这些修改将丢失。',
        okText: '放弃修改',
        cancelText: '继续编辑',
        okButtonProps: {danger: true},
        onOk: () => {
          setDrafts({});
          setConnectionEditing(false);
          setError(null);
          onClose();
        },
      });
      return;
    }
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

  const saveDrafts = async () => {
    if (!currentChannel || savingBatch || pendingChanges.length === 0) {
      return;
    }
    const invalid = pendingChanges.find(change => change.error);
    if (invalid) {
      setError(invalid.error ?? '请检查输入');
      message.error(invalid.error ?? '请检查输入');
      return;
    }
    setSavingBatch(true);
    setError(null);
    let nextChannel = currentChannel;
    let savedCount = 0;
    let failedModelId: string | null = null;
    try {
      for (const change of pendingChanges) {
        failedModelId = change.entry.model_id;
        nextChannel = await updateChannelModel(currentChannel.id, change.entry.model_id, change.patch);
        savedCount += 1;
        clearDraft(change.entry.model_id);
      }
      setCurrentChannel(nextChannel);
      onSaved(nextChannel);
      await snapshots.refetch();
      setEditingRowId(null);
      message.success('模型修改已保存');
    } catch (cause) {
      if (failedModelId) {
        // 失败行回到已保存值（与 US-PLT-05 失败不残留口径一致），其余未尝试行保留草稿
        clearDraft(failedModelId);
      }
      if (savedCount > 0) {
        setCurrentChannel(nextChannel);
        onSaved(nextChannel);
        await snapshots.refetch();
        message.warning(`已保存 ${savedCount} 个模型，其余未保存`);
      }
      setError(formatFailure(cause, '模型修改保存失败，请稍后重试'));
    } finally {
      setSavingBatch(false);
    }
  };

  const confirmRemove = (entry: CatalogEntry) => {
    modal.confirm({
      title: `移除模型 ${entry.model_id}？`,
      content: '该模型的上架状态、默认档与价格配置将一并删除，历史账单不受影响。',
      okText: '移除',
      cancelText: '取消',
      okButtonProps: {danger: true, autoInsertSpace: false},
      cancelButtonProps: {autoInsertSpace: false},
      onOk: () => removeModel(entry),
    });
  };

  const removeModel = async (entry: CatalogEntry) => {
    if (!currentChannel) {
      return;
    }
    setSavingModel(entry.model_id);
    setError(null);
    try {
      await removeChannelModel(currentChannel.id, entry.model_id);
      clearDraft(entry.model_id);
      if (editingRowId === entry.model_id) {
        setEditingRowId(null);
      }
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

  const cellEditProps = (entry: CatalogEntry) => {
    const editingRow = editingRowId === entry.model_id;
    return {
      onClick: () => {
        if (!editingRow) {
          setEditingRowId(entry.model_id);
        }
      },
      style: {cursor: editingRow ? 'default' : 'pointer'},
      ...(editingRow ? {} : {title: '单击进入编辑'}),
    };
  };

  const footer = (
    <Flex justify="flex-end" gap="small" wrap>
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
      {step === 2 && currentChannel && (
        <Button
          autoInsertSpace={false}
          type="primary"
          loading={savingBatch}
          disabled={pendingChanges.length === 0 || savingModel !== null || snapshots.isFetching}
          onClick={() => void saveDrafts()}>
          保存修改
        </Button>
      )}
    </Flex>
  );

  return (
    <DetailDrawer
      open={open}
      rootClassName="channel-setup-drawer"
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
      <Flex vertical gap={token.marginLG} style={{flex: 1, minHeight: 0}}>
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
                      <Flex gap="small" wrap align="center" style={{paddingBottom: 'var(--ant-padding-sm)'}}>
                        <ModelResyncButton
                          channelId={currentChannel.id}
                          disabled={
                            currentChannel.model_catalog.length === 0
                            || savingModel !== null
                            || savingBatch
                            || pendingChanges.length > 0
                          }
                          onSynced={() => void snapshots.refetch()} />
                        {pendingChanges.length > 0 && (
                          <Typography.Text type="warning">有 {pendingChanges.length} 个模型待保存</Typography.Text>
                        )}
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
                            title: '上游模型 ID',
                            key: 'upstream_model_id',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.upstream,
                            render: (_, entry) => {
                              const draft = drafts[entry.model_id];
                              if (editingRowId !== entry.model_id) {
                                return (
                                  <Typography.Text
                                    ellipsis={{tooltip: entry.upstream_model_id}}
                                    style={{display: 'block', width: '100%', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: token.fontSizeSM}}>
                                    {entry.upstream_model_id}
                                  </Typography.Text>
                                );
                              }
                              return (
                                <Input
                                  size="small"
                                  aria-label={`上游模型 ID ${entry.model_id}`}
                                  value={draft?.upstream_model_id ?? entry.upstream_model_id}
                                  disabled={savingBatch || savingModel !== null}
                                  onChange={event =>
                                    updateDraft(entry.model_id, {upstream_model_id: event.target.value})
                                  }
                                />
                              );
                            },
                          },
                          {
                            title: '能力',
                            key: 'capability',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.capability,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              const draft = drafts[entry.model_id];
                              const effectiveCapabilities = draft?.capabilities
                                ?? (entry.capabilities?.length ? entry.capabilities : snapshot?.capabilities ?? []);
                              if (editingRowId !== entry.model_id) {
                                const displayCapabilities = entry.capabilities?.length
                                  ? entry.capabilities
                                  : snapshot?.capabilities;
                                const text = displayCapabilities == null
                                  ? '上游未提供'
                                  : capabilityText(displayCapabilities);
                                return (
                                  <Typography.Text ellipsis={{tooltip: text}} style={{display: 'block', width: '100%'}}>
                                    {text}
                                  </Typography.Text>
                                );
                              }
                              return (
                                <Select<ModelCapability[]>
                                  aria-label={`能力 ${entry.model_id}`} mode="multiple" size="small"
                                  value={effectiveCapabilities}
                                  disabled={savingBatch || savingModel !== null || snapshots.isFetching}
                                  onChange={capabilities => updateDraft(entry.model_id, {capabilities})}
                                  options={MODEL_CAPABILITY_OPTIONS} maxTagCount={2} placeholder="上游未提供" style={{width: '100%'}}
                                />
                              );
                            },
                          },
                          {
                            title: '上下文窗口',
                            key: 'context_window',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.context,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              const draft = drafts[entry.model_id];
                              if (editingRowId !== entry.model_id) {
                                const source = snapshot?.field_sources?.context_window;
                                return (
                                  <Tooltip title={`来源：${LEVEL_SOURCE_TEXT[source ?? 'unknown'] ?? '上游未提供'}`}>
                                    <Typography.Text
                                      ellipsis
                                      style={{display: 'block', width: '100%', fontVariantNumeric: 'tabular-nums'}}>
                                      {formatWindowValue(snapshot?.context_window ?? null)}
                                    </Typography.Text>
                                  </Tooltip>
                                );
                              }
                              const value = draft?.context_window !== undefined
                                ? draft.context_window
                                : snapshot?.context_window ?? null;
                              const windowDirty = draft?.context_window !== undefined
                                && (draft.context_window === null
                                  ? snapshot?.field_sources?.context_window === 'operator'
                                  : draft.context_window !== (snapshot?.context_window ?? null));
                              return <WindowOverrideCell label={`上下文窗口 ${entry.model_id}`}
                                value={value}
                                source={snapshot?.field_sources?.context_window}
                                dirty={windowDirty}
                                disabled={savingBatch || savingModel !== null || snapshots.isFetching}
                                onChange={next => updateDraft(entry.model_id, {context_window: next})} />;
                            },
                          },
                          {
                            title: '最大输出',
                            key: 'max_output_tokens',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.output,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              const draft = drafts[entry.model_id];
                              if (editingRowId !== entry.model_id) {
                                const source = snapshot?.field_sources?.max_output_tokens;
                                return (
                                  <Tooltip title={`来源：${LEVEL_SOURCE_TEXT[source ?? 'unknown'] ?? '上游未提供'}`}>
                                    <Typography.Text
                                      ellipsis
                                      style={{display: 'block', width: '100%', fontVariantNumeric: 'tabular-nums'}}>
                                      {formatWindowValue(snapshot?.max_output_tokens ?? null)}
                                    </Typography.Text>
                                  </Tooltip>
                                );
                              }
                              const value = draft?.max_output_tokens !== undefined
                                ? draft.max_output_tokens
                                : snapshot?.max_output_tokens ?? null;
                              const outputDirty = draft?.max_output_tokens !== undefined
                                && (draft.max_output_tokens === null
                                  ? snapshot?.field_sources?.max_output_tokens === 'operator'
                                  : draft.max_output_tokens !== (snapshot?.max_output_tokens ?? null));
                              return <WindowOverrideCell label={`最大输出 ${entry.model_id}`}
                                value={value}
                                source={snapshot?.field_sources?.max_output_tokens}
                                dirty={outputDirty}
                                disabled={savingBatch || savingModel !== null || snapshots.isFetching}
                                onChange={next => updateDraft(entry.model_id, {max_output_tokens: next})} />;
                            },
                          },
                          {
                            title: '向量维度',
                            key: 'embedding_dimensions',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.embedding,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              const draft = drafts[entry.model_id];
                              const effectiveCapabilities = draft?.capabilities
                                ?? (entry.capabilities?.length ? entry.capabilities : snapshot?.capabilities ?? []);
                              if (!effectiveCapabilities.includes('embedding')) {
                                return <Typography.Text type="secondary">—</Typography.Text>;
                              }
                              if (editingRowId !== entry.model_id) {
                                const value = snapshot?.embedding_dimensions ?? null;
                                if (value == null) {
                                  return (
                                    <Tooltip title="向量维度未补齐：须补齐后才可用于向量用途">
                                      <Flex align="center" gap={4} style={{minWidth: 0}}>
                                        <WarningOutlined style={{fontSize: token.fontSizeSM, color: 'var(--ant-color-warning)', flex: 'none'}} />
                                        <Typography.Text type="warning" ellipsis style={{display: 'block', minWidth: 0}}>
                                          未补齐
                                        </Typography.Text>
                                      </Flex>
                                    </Tooltip>
                                  );
                                }
                                const source = snapshot?.field_sources?.embedding_dimensions;
                                return (
                                  <Tooltip title={`来源：${LEVEL_SOURCE_TEXT[source ?? 'unknown'] ?? '上游未提供'}`}>
                                    <Typography.Text
                                      ellipsis
                                      style={{display: 'block', width: '100%', fontVariantNumeric: 'tabular-nums'}}>
                                      {value}
                                    </Typography.Text>
                                  </Tooltip>
                                );
                              }
                              const value = draft?.embedding_dimensions !== undefined
                                ? draft.embedding_dimensions
                                : snapshot?.embedding_dimensions ?? null;
                              const embeddingDirty = draft?.embedding_dimensions !== undefined
                                && (draft.embedding_dimensions === null
                                  ? snapshot?.field_sources?.embedding_dimensions === 'operator'
                                  : draft.embedding_dimensions !== (snapshot?.embedding_dimensions ?? null));
                              return <WindowOverrideCell label={`向量维度 ${entry.model_id}`}
                                value={value}
                                source={snapshot?.field_sources?.embedding_dimensions}
                                dirty={embeddingDirty}
                                placeholder="未补齐"
                                emptyText="未补齐"
                                disabled={savingBatch || savingModel !== null || snapshots.isFetching}
                                onChange={next => updateDraft(entry.model_id, {embedding_dimensions: next})} />;
                            },
                          },
                          {
                            title: '思考档位',
                            key: 'thinking',
                            onCell: entry => cellEditProps(entry),
                            width: ADDED_COLUMNS.thinking,
                            render: (_, entry) => {
                              const snapshot = snapshotOf(entry.model_id);
                              const draft = drafts[entry.model_id];
                              const hint = snapshot?.thinking_levels_hint ?? null;
                              if (editingRowId !== entry.model_id) {
                                const levels = snapshot?.thinking_levels ?? null;
                                const source = snapshot?.field_sources?.thinking_levels;
                                const defaultLevel = snapshot?.default_level ?? null;
                                const tip = `${LEVEL_SOURCE_TEXT[source ?? 'unknown'] ?? '上游未提供'}${defaultLevel
                                  ? ` · 默认档 ${thinkingLevelLabel(defaultLevel)}` : ''}${hint ? ` · ${hint}` : ''}`;
                                return (
                                  <Flex align="center" gap={4} style={{minWidth: 0}}>
                                    <Typography.Text
                                      ellipsis={{tooltip: tip}}
                                      style={{flex: 1, minWidth: 0, display: 'block'}}>
                                      {thinkingLevelsText(levels)}
                                    </Typography.Text>
                                    {hint && (
                                      <Tooltip title={hint}>
                                        <WarningOutlined style={{fontSize: token.fontSizeSM, color: 'var(--ant-color-warning)', flex: 'none'}} />
                                      </Tooltip>
                                    )}
                                  </Flex>
                                );
                              }
                              const value = draft?.thinking_levels !== undefined
                                ? draft.thinking_levels
                                : snapshot?.thinking_levels ?? null;
                              const source = draft?.thinking_levels !== undefined
                                ? (draft.thinking_levels === null ? 'preset' : 'operator')
                                : snapshot?.field_sources?.thinking_levels;
                              return <ThinkingOverrideCell modelId={entry.model_id}
                                value={value}
                                levelsSource={source}
                                defaultLevel={snapshot?.default_level ?? null}
                                hint={hint}
                                dirty={dirtyIds.has(entry.model_id)}
                                disabled={savingBatch || savingModel !== null || snapshots.isFetching}
                                onChange={levels => updateDraft(entry.model_id, {thinking_levels: levels})}
                                onFollowPreset={() => updateDraft(entry.model_id, {thinking_levels: null})} />;
                            },
                          },
                          {
                            title: '操作',
                            key: 'actions',
                            width: ADDED_COLUMNS.actions,
                            render: (_, entry) => {
                              const editingRow = editingRowId === entry.model_id;
                              return (
                                <Flex align="center" gap={4}>
                                  {editingRow && (
                                    <Button
                                      type="link"
                                      size="small"
                                      autoInsertSpace={false}
                                      aria-label={`完成编辑 ${entry.model_id}`}
                                      disabled={savingBatch || savingModel !== null}
                                      onClick={() => setEditingRowId(null)}>
                                      完成
                                    </Button>
                                  )}
                                  <Button
                                    type="link"
                                    size="small"
                                    danger
                                    autoInsertSpace={false}
                                    aria-label={`移除模型 ${entry.model_id}`}
                                    disabled={savingBatch || savingModel === entry.model_id}
                                    onClick={() => confirmRemove(entry)}>
                                    移除
                                  </Button>
                                </Flex>
                              );
                            },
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
          width={520}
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

function sameStringSet(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right);
  return left.every(value => rightSet.has(value));
}

const LEVEL_SOURCE_TEXT: Record<string, string> = {
  operator: '运营维护',
  upstream: '上游同步',
  preset: '官方预置',
  unknown: '上游未提供',
};

function formatWindowValue(value: number | null | undefined) {
  return value == null ? '未提供' : value.toLocaleString();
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
