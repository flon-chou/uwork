import {CONTROLS} from '@/theme/controls';
import {Alert, Button, Checkbox, Flex, Input, Select, Space, theme, Typography} from 'antd';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  addChannelModels,
  getChannelModelCandidates,
  syncChannelModels,
  type CatalogEntry,
  type ChannelModelAddition,
  type ChannelModelBatchResult,
  type ChannelModelCandidate,
} from '@/api/model';
import {ApiRequestError, formatApiError} from '@/api/http';
import {capabilityText} from './modelCapabilities';
import DataTable from '@/components/DataTable';
import ModelIcon from '@/components/ModelIcon';
import {
  CANDIDATE_COLUMNS,
  CANDIDATE_LIST_HEIGHT,
  CHANNEL_CONTENT_WIDTH,
} from './channelLayout';

export interface ModelPickerProps {
  channelId: string;
  /** 渠道供应商标识：平台模型 ID 由服务端按「供应商标识/上游模型 ID」生成，不在候选表展示。 */
  provider: string;
  iconUrl?: string | null;
  candidates?: ChannelModelCandidate[];
  onAdded?: (models: CatalogEntry[], result: ChannelModelBatchResult) => void;
  autoSync?: boolean;
}

type CandidateStatusFilter = 'all' | 'unadded' | 'added';

export default function ModelPicker({
  channelId,
  provider,
  iconUrl,
  candidates,
  onAdded,
  autoSync = true,
}: ModelPickerProps) {
  const {token} = theme.useToken();
  const [items, setItems] = useState<ChannelModelCandidate[]>(candidates ?? []);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CandidateStatusFilter>('all');
  const [syncing, setSyncing] = useState(false);
  const [loadingCache, setLoadingCache] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [result, setResult] = useState<ChannelModelBatchResult | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualUpstream, setManualUpstream] = useState('');
  const autoLoadedChannel = useRef<string | null>(null);

  useEffect(() => {
    const next = candidates ?? [];
    setItems(next.map(candidate => ({...candidate})));
    setSelected(new Set());
    setQuery('');
    setStatusFilter('all');
    setSyncError(null);
    setAddError(null);
    setResult(null);
    setSyncedAt(null);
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
      setSyncedAt(synced.synced_at);
      setSelected(new Set());
    } catch (cause) {
      setSyncError(formatFailure(cause, '模型同步失败，请检查渠道连接或手动添加模型'));
    } finally {
      setSyncing(false);
    }
  };

  const loadCachedOrSync = async () => {
    setLoadingCache(true);
    try {
      const cached = await getChannelModelCandidates(channelId);
      if (cached.synced_at) {
        setItems(cached.candidates.map(candidate => ({...candidate})));
        setSyncedAt(cached.synced_at);
        return;
      }
    } catch {
      // 缓存读取失败不阻断：走一次实时同步，由同步错误提示兜底
    } finally {
      setLoadingCache(false);
    }
    await sync();
  };

  useEffect(() => {
    if (
      !autoSync ||
      candidates !== undefined ||
      !channelId ||
      autoLoadedChannel.current === channelId
    ) {
      return;
    }
    autoLoadedChannel.current = channelId;
    void loadCachedOrSync();
  }, [autoSync, candidates, channelId]);

  const addSelected = async () => {
    if (busy || selectedCandidates.length === 0) {
      return;
    }
    await addModels(
      selectedCandidates.map(candidate => ({upstream_model_id: candidate.upstream_model_id})),
    );
  };

  const addManual = async () => {
    const upstreamModelId = manualUpstream.trim();
    if (!upstreamModelId) {
      setAddError('请填写上游模型 ID');
      return;
    }
    await addModels([{upstream_model_id: upstreamModelId}], true);
  };

  const addModels = async (models: ChannelModelAddition[], manual = false) => {
    const requested = new Set(models.map(model => model.upstream_model_id));
    setAdding(true);
    setAddError(null);
    setResult(null);
    try {
      const added = await addChannelModels(channelId, models);
      // 服务端按上游模型 ID 幂等，且整批原子提交：成功即这批上游 ID 均已在目录中
      setItems(previous =>
        previous.map(candidate =>
          requested.has(candidate.upstream_model_id) ? {...candidate, already_added: true} : candidate,
        ),
      );
      setSelected(new Set());
      setResult(added);
      if (manual) {
        setManualOpen(false);
        setManualUpstream('');
      }
      onAdded?.(
        models.map(model => ({
          model_id: platformModelId(provider, model.upstream_model_id),
          upstream_model_id: model.upstream_model_id,
        })),
        added,
      );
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

  return (
    <Flex vertical gap={token.marginMD} className="channel-model-list-fill">
      <Flex gap={token.marginSM} wrap align="center">
        <Button type="primary" loading={syncing} disabled={adding || loadingCache} onClick={sync}>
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
        {syncedAt && (
          <Typography.Text type="secondary">
            {`上次同步 ${formatInstant(syncedAt)}`}
          </Typography.Text>
        )}
      </Flex>
      {syncError && <Alert type="error" showIcon title={syncError} />}
      {addError && <Alert type="error" showIcon title={addError} />}
      {result && (
        <Alert
          type={result.snapshot_warning ? 'warning' : 'success'}
          showIcon
          title={`已添加 ${result.added}，跳过 ${result.skipped}${result.snapshot_warning ? `；${result.snapshot_warning}` : ''}`}
        />
      )}
      {manualOpen && (
        <Flex vertical gap={token.marginSM} style={{padding: token.paddingMD, background: token.colorFillAlter}}>
          <Typography.Text strong>手动添加渠道模型</Typography.Text>
          <Space wrap align="end">
            <div>
              <Typography.Text type="secondary">上游模型 ID</Typography.Text>
              <Input
                aria-label="手动上游模型 ID"
                value={manualUpstream}
                disabled={busy}
                onChange={event => setManualUpstream(event.target.value)}
                placeholder="供应商侧模型标识"
              />
            </div>
            <Button type="primary" loading={adding} onClick={addManual}>
              添加手动模型
            </Button>
          </Space>
        </Flex>
      )}
      {(syncing || loadingCache || syncedAt !== null || items.length > 0) && (
        <div className="channel-model-list-fill">
          <DataTable<ChannelModelCandidate>
          rowKey="upstream_model_id"
          size="compact"
          loading={syncing || loadingCache}
          pagination={{pageSize: 20, showSizeChanger: false}}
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
              render: (value: string, candidate) => (
                <Flex align="center" gap={token.marginXS}>
                  <ModelIcon iconUrl={iconUrl} size={20} />
                  <span>{value}</span>
                  {candidate.already_added && (
                    <Typography.Text type="secondary">（已添加）</Typography.Text>
                  )}
                </Flex>
              ),
            },
            {
              title: '能力标签', key: 'capabilities', width: CANDIDATE_COLUMNS.capability,
              ellipsis: true,
              render: (_, candidate) => capabilityText(candidate.capabilities),
            },
            {
              title: '上下文窗口', key: 'context_window', width: CANDIDATE_COLUMNS.context,
              render: (_, candidate) => candidate.context_window == null ? '上游未提供' : candidate.context_window.toLocaleString(),
            },
            {
              title: '最大输出', key: 'max_output_tokens', width: CANDIDATE_COLUMNS.output,
              render: (_, candidate) => candidate.max_output_tokens == null ? '上游未提供' : candidate.max_output_tokens.toLocaleString(),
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

/** 与服务端生成规则一致的本地合并键（ADR-028）；平台模型 ID 不展示，最终以服务端渠道目录为准。 */
function platformModelId(provider: string, upstreamModelId: string) {
  return `${provider}/${upstreamModelId.trim()}`;
}

function formatInstant(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}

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
