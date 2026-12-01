import {CONTROLS} from '@/theme/controls';
import {Alert, Button, Checkbox, Flex, Input, Select, Space, theme, Typography} from 'antd';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  addChannelModels,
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

export default function ModelPicker({
  channelId,
  iconUrl,
  candidates,
  onAdded,
  autoSync = true,
}: ModelPickerProps) {
  const {token} = theme.useToken();
  const [items, setItems] = useState<ChannelModelCandidate[]>(candidates ?? []);
  const [platformIds, setPlatformIds] = useState<Record<string, string>>({});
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
  const [manualModelId, setManualModelId] = useState('');
  const autoSyncedChannel = useRef<string | null>(null);

  useEffect(() => {
    const next = candidates ?? [];
    setItems(next.map(candidate => ({...candidate})));
    setPlatformIds(toPlatformIds(next));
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
      setPlatformIds(toPlatformIds(next));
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
    const models: CatalogEntry[] = selectedCandidates.map(candidate => ({
      model_id: platformIds[candidate.upstream_model_id]?.trim() || candidate.upstream_model_id,
      upstream_model_id: candidate.upstream_model_id,
    }));
    await addModels(models);
  };

  const addManual = async () => {
    const upstreamModelId = manualUpstream.trim();
    const modelId = manualModelId.trim();
    if (!upstreamModelId || !modelId) {
      setAddError('请填写上游模型 ID 与平台模型 ID');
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
      }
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

  const updatePlatformId = (upstreamModelId: string, value: string) => {
    setPlatformIds(previous => ({...previous, [upstreamModelId]: value}));
  };

  const changeManualUpstream = (value: string) => {
    setManualModelId(previous => (!previous || previous === manualUpstream ? value : previous));
    setManualUpstream(value);
  };

  return (
    <Flex vertical gap={token.marginMD} className="channel-model-list-fill">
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
              <Input
                aria-label="手动平台模型 ID"
                value={manualModelId}
                disabled={busy}
                onChange={event => setManualModelId(event.target.value)}
                placeholder="平台统一模型标识"
              />
            </div>
            <Button type="primary" loading={adding} onClick={addManual}>
              添加手动模型
            </Button>
          </Space>
        </Flex>
      )}
      {(syncing || items.length > 0) && (
        <div className="channel-model-list-fill">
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
              title: '平台模型 ID',
              key: 'model_id',
              width: CANDIDATE_COLUMNS.platform,
              render: (_, candidate) => {
                if (candidate.already_added) {
                  return <Typography.Text type="secondary">平台 ID 已存在</Typography.Text>;
                }
                return (
                  <Flex vertical gap={token.marginXXS}>
                    {candidate.model_ids.length > 0 && (
                      <Typography.Text type="secondary">
                        已关联：{candidate.model_ids.join('、')}
                      </Typography.Text>
                    )}
                    <Input
                      aria-label={`${candidate.upstream_model_id} 平台模型 ID`}
                      value={platformIds[candidate.upstream_model_id] ?? ''}
                      disabled={busy}
                      onChange={event =>
                        updatePlatformId(candidate.upstream_model_id, event.target.value)
                      }
                      placeholder={candidate.upstream_model_id}
                    />
                  </Flex>
                );
              },
            },
          ]}
        />
        </div>
      )}
      {selectedCandidates.length > 0 && (
        <Typography.Text type="secondary">已选择 {selectedCandidates.length} 个未添加模型。</Typography.Text>
      )}
    </Flex>
  );
}

function toPlatformIds(candidates: ChannelModelCandidate[]) {
  return Object.fromEntries(
    candidates.map(candidate => [candidate.upstream_model_id, candidate.upstream_model_id]),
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
