import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  Button,
  Checkbox,
  Flex,
  Input,
  Radio,
  Select,
  Space,
  Tag,
  theme,
  Typography,
} from 'antd';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  addChannelModels,
  listAdminModels,
  syncChannelModels,
  type CatalogEntry,
  type ChannelModelBatchResult,
  type ChannelModelCandidate,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';
import ModelIcon from '@/components/ModelIcon';
import {
  CANDIDATE_COLUMNS,
  CANDIDATE_LIST_HEIGHT,
  CHANNEL_CONTENT_WIDTH,
} from './channelLayout';

export interface ModelPickerProps {
  channelId: string;
  iconUrl?: string | null;
  candidates?: ChannelModelCandidate[];
  onAdded?: (models: CatalogEntry[], result: ChannelModelBatchResult) => void;
  autoSync?: boolean;
}

type CandidateStatusFilter = 'all' | 'unadded' | 'added';
type AddMode = 'create' | 'link';

interface CandidateDraft {
  mode: AddMode;
  modelId: string;
}

export default function ModelPicker({
  channelId,
  iconUrl,
  candidates,
  onAdded,
  autoSync = true,
}: ModelPickerProps) {
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const platformModels = useQuery({queryKey: ['admin-models'], queryFn: listAdminModels});
  const [items, setItems] = useState<ChannelModelCandidate[]>(candidates ?? []);
  const [drafts, setDrafts] = useState<Record<string, CandidateDraft>>({});
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CandidateStatusFilter>('all');
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [result, setResult] = useState<ChannelModelBatchResult | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualUpstream, setManualUpstream] = useState('');
  const [manualMode, setManualMode] = useState<AddMode>('create');
  const [manualModelId, setManualModelId] = useState('');
  const autoSyncedChannel = useRef<string | null>(null);

  useEffect(() => {
    const next = candidates ?? [];
    setItems(next.map(candidate => ({...candidate})));
    setDrafts(toDrafts(next));
    setSelected(new Set());
    setQuery('');
    setStatusFilter('all');
    setSyncError(null);
    setAddError(null);
    setResult(null);
  }, [candidates, channelId]);

  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return items.filter(candidate => {
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'added' ? candidate.already_added : !candidate.already_added);
      return (
        matchesStatus && candidate.upstream_model_id.toLocaleLowerCase().includes(normalizedQuery)
      );
    });
  }, [items, query, statusFilter]);

  const selectable = filtered.filter(candidate => !candidate.already_added);
  const selectedInFilter = selectable.filter(candidate => selected.has(candidate.upstream_model_id));
  const allFilteredSelected =
    selectable.length > 0 && selectedInFilter.length === selectable.length;
  const someFilteredSelected =
    selectedInFilter.length > 0 && selectedInFilter.length < selectable.length;
  const selectedCandidates = items.filter(
    candidate => selected.has(candidate.upstream_model_id) && !candidate.already_added,
  );
  const busy = syncing || adding;

  const sync = async () => {
    if (busy) {
      return;
    }
    setSyncing(true);
    setSyncError(null);
    setAddError(null);
    setResult(null);
    try {
      const synced = await syncChannelModels(channelId);
      const next = synced.candidates.map(candidate => ({...candidate}));
      setItems(next);
      setDrafts(toDrafts(next));
      setSelected(new Set());
    } catch (cause) {
      setSyncError(formatFailure(cause, '模型同步失败，请检查渠道连接或手动添加模型'));
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (
      !autoSync ||
      candidates !== undefined ||
      !channelId ||
      autoSyncedChannel.current === channelId
    ) {
      return;
    }
    autoSyncedChannel.current = channelId;
    void sync();
  }, [autoSync, candidates, channelId]);

  const addSelected = async () => {
    if (busy || selectedCandidates.length === 0) {
      return;
    }
    const models: CatalogEntry[] = [];
    for (const candidate of selectedCandidates) {
      const draft = drafts[candidate.upstream_model_id];
      const modelId = draft?.modelId.trim();
      if (!draft || !modelId) {
        setAddError(
          draft?.mode === 'link'
            ? '请为每个候选选择要关联的平台模型'
            : '请填写每个新增平台模型的平台模型 ID',
        );
        return;
      }
      models.push({model_id: modelId, upstream_model_id: candidate.upstream_model_id});
    }
    await addModels(models);
  };

  const addManual = async () => {
    const upstreamModelId = manualUpstream.trim();
    const modelId = manualModelId.trim();
    if (!upstreamModelId || !modelId) {
      setAddError(
        manualMode === 'link'
          ? '请填写上游模型 ID 并选择要关联的平台模型'
          : '请填写上游模型 ID 与平台模型 ID',
      );
      return;
    }
    await addModels([{model_id: modelId, upstream_model_id: upstreamModelId}], true);
  };

  const addModels = async (models: CatalogEntry[], manual = false) => {
    const requestedByUpstream = new Map<string, string[]>();
    for (const model of models) {
      requestedByUpstream.set(model.upstream_model_id, [
        ...(requestedByUpstream.get(model.upstream_model_id) ?? []),
        model.model_id,
      ]);
    }
    setAdding(true);
    setAddError(null);
    setResult(null);
    try {
      const added = await addChannelModels(channelId, models);
      setItems(previous =>
        previous.map(candidate => {
          const modelIds = [...new Set([
            ...candidate.model_ids,
            ...(requestedByUpstream.get(candidate.upstream_model_id) ?? []),
          ])];
          return {
            ...candidate,
            model_ids: modelIds,
            already_added: modelIds.includes(candidate.upstream_model_id),
          };
        }),
      );
      setSelected(new Set());
      setResult(added);
      if (manual) {
        setManualOpen(false);
        setManualUpstream('');
        setManualModelId('');
        setManualMode('create');
      }
      void queryClient.invalidateQueries({queryKey: ['admin-models']});
      onAdded?.(models, added);
    } catch (cause) {
      setAddError(formatFailure(cause, '模型添加失败，请稍后重试'));
    } finally {
      setAdding(false);
    }
  };

  const toggleCandidate = (candidate: ChannelModelCandidate, checked: boolean) => {
    if (candidate.already_added || busy) {
      return;
    }
    setSelected(previous => {
      const next = new Set(previous);
      if (checked) {
        next.add(candidate.upstream_model_id);
      } else {
        next.delete(candidate.upstream_model_id);
      }
      return next;
    });
  };

  const toggleFiltered = (checked: boolean) => {
    if (busy) {
      return;
    }
    setSelected(previous => {
      const next = new Set(previous);
      for (const candidate of selectable) {
        if (checked) {
          next.add(candidate.upstream_model_id);
        } else {
          next.delete(candidate.upstream_model_id);
        }
      }
      return next;
    });
  };

  const updateDraft = (upstreamModelId: string, patch: Partial<CandidateDraft>) => {
    setDrafts(previous => {
      const current = previous[upstreamModelId] ?? {
        mode: 'create' as const,
        modelId: upstreamModelId,
      };
      return {...previous, [upstreamModelId]: {...current, ...patch}};
    });
  };

  const changeManualMode = (mode: AddMode) => {
    setManualMode(mode);
    setManualModelId(mode === 'create' ? manualUpstream : '');
  };

  const changeManualUpstream = (value: string) => {
    setManualUpstream(value);
    if (manualMode === 'create' && (!manualModelId || manualModelId === manualUpstream)) {
      setManualModelId(value);
    }
  };

  return (
    <Flex vertical gap={token.marginMD}>
      <Alert
        type="info"
        showIcon
        title="同步只读取上游候选，不会自动添加模型或改变渠道状态。"
        description="每个候选可新增平台模型或关联已有平台模型；同步失败时可手动添加。"
      />
      <Flex gap={token.marginSM} wrap align="center">
        <Button type="primary" loading={syncing} disabled={adding} onClick={sync}>
          同步模型
        </Button>
        <Input.Search
          aria-label="搜索模型"
          placeholder="搜索上游模型 ID"
          allowClear
          value={query}
          disabled={busy}
          onChange={event => setQuery(event.target.value)}
          style={{width: CONTROLS.inputLg}}
        />
        <Select<CandidateStatusFilter>
          aria-label="候选状态"
          value={statusFilter}
          disabled={busy}
          onChange={setStatusFilter}
          options={[
            {value: 'all', label: '全部候选'},
            {value: 'unadded', label: '仅未添加'},
            {value: 'added', label: '仅已添加'},
          ]}
          style={{width: CONTROLS.inputSm}}
        />
        <Button
          loading={adding}
          disabled={syncing || selectedCandidates.length === 0}
          onClick={addSelected}>
          添加所选
        </Button>
        <Button disabled={busy} onClick={() => setManualOpen(previous => !previous)}>
          手动添加模型
        </Button>
      </Flex>
      {syncError && <Alert type="error" showIcon title={syncError} />}
      {addError && <Alert type="error" showIcon title={addError} />}
      {result && (
        <Alert
          type="success"
          showIcon
          title={`已添加 ${result.added}，跳过 ${result.skipped}`}
        />
      )}
      {manualOpen && (
        <Flex vertical gap={token.marginSM} style={{padding: token.paddingMD, background: token.colorFillAlter}}>
          <Typography.Text strong>手动添加渠道模型</Typography.Text>
          <Radio.Group
            aria-label="手动添加方式"
            value={manualMode}
            disabled={busy}
            onChange={event => changeManualMode(event.target.value as AddMode)}
            options={[
              {value: 'create', label: '新增平台模型'},
              {value: 'link', label: '关联已有平台模型'},
            ]}
          />
          <Space wrap align="start">
            <div>
              <Typography.Text type="secondary">上游模型 ID</Typography.Text>
              <Input
                aria-label="手动上游模型 ID"
                value={manualUpstream}
                disabled={busy}
                onChange={event => changeManualUpstream(event.target.value)}
                placeholder="供应商侧模型标识"
              />
            </div>
            <div>
              <Typography.Text type="secondary">平台模型 ID</Typography.Text>
              {manualMode === 'create' ? (
                <Input
                  aria-label="手动平台模型 ID"
                  value={manualModelId}
                  disabled={busy}
                  onChange={event => setManualModelId(event.target.value)}
                  placeholder="平台统一模型标识"
                />
              ) : (
                <Select
                  aria-label="手动关联平台模型"
                  value={manualModelId || undefined}
                  disabled={busy}
                  onChange={setManualModelId}
                  placeholder="选择已有平台模型"
                  options={(platformModels.data ?? []).map(model => ({
                    value: model.model_id,
                    label: (
                      <Flex align="center" gap={token.marginXS}>
                        <ModelIcon iconUrl={model.icon_url} size={20} />
                        <span>{`${model.label}（${model.model_id}）`}</span>
                      </Flex>
                    ),
                  }))}
                  style={{width: CONTROLS.inputXl}}
                />
              )}
            </div>
            <Button type="primary" loading={adding} onClick={addManual}>
              添加手动模型
            </Button>
          </Space>
        </Flex>
      )}
      {(syncing || items.length > 0) && (
        <DataTable<ChannelModelCandidate>
          rowKey="upstream_model_id"
          size="compact"
          loading={syncing}
          pagination={false}
          emptyText="没有符合当前搜索或筛选条件的候选。"
          dataSource={filtered}
          scroll={{x: CHANNEL_CONTENT_WIDTH, y: CANDIDATE_LIST_HEIGHT}}
          columns={[
            {
              title: (
                <Checkbox
                  aria-label="全选当前筛选"
                  checked={allFilteredSelected}
                  indeterminate={someFilteredSelected}
                  disabled={busy || selectable.length === 0}
                  onChange={event => toggleFiltered(event.target.checked)}
                />
              ),
              key: 'selection',
              width: CANDIDATE_COLUMNS.selection,
              render: (_, candidate) => (
                <Checkbox
                  aria-label={candidate.upstream_model_id}
                  checked={selected.has(candidate.upstream_model_id)}
                  disabled={busy || candidate.already_added}
                  onChange={event => toggleCandidate(candidate, event.target.checked)}
                />
              ),
            },
            {
              title: '上游模型 ID',
              key: 'upstream_model_id',
              dataIndex: 'upstream_model_id',
              width: CANDIDATE_COLUMNS.upstream,
              ellipsis: true,
              render: (value: string) => (
                <Flex align="center" gap={token.marginXS}>
                  <ModelIcon iconUrl={iconUrl} size={20} />
                  <span>{value}</span>
                </Flex>
              ),
            },
            {
              title: '添加方式',
              key: 'mode',
              width: CANDIDATE_COLUMNS.mode,
              render: (_, candidate) => {
                const draft = drafts[candidate.upstream_model_id] ?? toDraft(candidate);
                if (candidate.already_added) {
                  return <Tag>平台 ID 已存在</Tag>;
                }
                return (
                  <Radio.Group
                    aria-label={`${candidate.upstream_model_id} 添加方式`}
                    value={draft.mode}
                    disabled={busy}
                    onChange={event =>
                      updateDraft(
                        candidate.upstream_model_id,
                        event.target.value === 'link'
                          ? {mode: 'link', modelId: ''}
                          : {mode: 'create', modelId: candidate.upstream_model_id},
                      )
                    }
                    options={[
                      {value: 'create', label: '新增平台模型'},
                      {value: 'link', label: '关联已有平台模型'},
                    ]}
                  />
                );
              },
            },
            {
              title: '平台模型',
              key: 'model_id',
              width: CANDIDATE_COLUMNS.platform,
              render: (_, candidate) => {
                const draft = drafts[candidate.upstream_model_id] ?? toDraft(candidate);
                if (candidate.already_added) {
                  return <Typography.Text type="secondary">平台 ID 已存在</Typography.Text>;
                }
                return (
                  <Flex vertical gap={token.marginXS}>
                    {candidate.model_ids.length > 0 && (
                      <Typography.Text type="secondary">
                        已关联：{candidate.model_ids.join('、')}
                      </Typography.Text>
                    )}
                    {draft.mode === 'create' ? (
                      <Input
                        aria-label={`${candidate.upstream_model_id} 平台模型 ID`}
                        value={draft.modelId}
                        disabled={busy}
                        onChange={event =>
                          updateDraft(candidate.upstream_model_id, {modelId: event.target.value})
                        }
                        placeholder="平台统一模型标识"
                      />
                    ) : (
                      <Select
                        aria-label={`${candidate.upstream_model_id} 关联平台模型`}
                        value={draft.modelId || undefined}
                        disabled={busy}
                        onChange={value => updateDraft(candidate.upstream_model_id, {modelId: value})}
                        placeholder="选择已有平台模型"
                        options={(platformModels.data ?? []).map(model => ({
                          value: model.model_id,
                          label: (
                            <Flex align="center" gap={token.marginXS}>
                              <ModelIcon iconUrl={model.icon_url} size={20} />
                              <span>{`${model.label}（${model.model_id}）`}</span>
                            </Flex>
                          ),
                        }))}
                        style={{width: '100%'}}
                      />
                    )}
                  </Flex>
                );
              },
            },
          ]}
        />
      )}
      {selectedCandidates.length > 0 && (
        <Typography.Text type="secondary">已选择 {selectedCandidates.length} 个未添加模型。</Typography.Text>
      )}
    </Flex>
  );
}

function toDraft(candidate: ChannelModelCandidate): CandidateDraft {
  return {mode: 'create', modelId: candidate.upstream_model_id};
}

function toDrafts(candidates: ChannelModelCandidate[]) {
  return Object.fromEntries(
    candidates.map(candidate => [candidate.upstream_model_id, toDraft(candidate)]),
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
