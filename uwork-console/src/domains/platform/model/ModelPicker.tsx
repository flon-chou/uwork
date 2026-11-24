// 模型同步与选择性添加：同步只读候选，批量添加显式提交；已添加候选禁用并反馈幂等跳过数。

import {
  Alert,
  Button,
  Checkbox,
  Flex,
  Input,
  Select,
  Tag,
  theme,
  Typography,
} from 'antd';
import {useEffect, useMemo, useState} from 'react';
import {
  addChannelModels,
  syncChannelModels,
  type CatalogEntry,
  type ChannelModelBatchResult,
  type ChannelModelCandidate,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';

export interface ModelPickerProps {
  channelId: string;
  /** 可选初始候选；渠道 Drawer 通常由用户点击同步后加载。 */
  candidates?: ChannelModelCandidate[];
  onAdded?: (models: CatalogEntry[], result: ChannelModelBatchResult) => void;
}

type CandidateStatusFilter = 'all' | 'unadded' | 'added';

export default function ModelPicker({channelId, candidates, onAdded}: ModelPickerProps) {
  const {token} = theme.useToken();
  const [items, setItems] = useState<ChannelModelCandidate[]>(candidates ?? []);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CandidateStatusFilter>('all');
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [result, setResult] = useState<ChannelModelBatchResult | null>(null);

  useEffect(() => {
    setItems(candidates ?? []);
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
      setItems(synced.candidates.map(candidate => ({...candidate})));
      setSelected(new Set());
    } catch (cause) {
      setSyncError(formatFailure(cause, '模型同步失败，请检查渠道连接或手动添加模型'));
    } finally {
      setSyncing(false);
    }
  };

  const addSelected = async () => {
    if (busy || selectedCandidates.length === 0) {
      return;
    }
    const models: CatalogEntry[] = selectedCandidates.map(candidate => ({
      model_id: candidate.upstream_model_id,
      upstream_model_id: candidate.upstream_model_id,
    }));
    const requestedIds = new Set(models.map(model => model.upstream_model_id));
    setAdding(true);
    setAddError(null);
    setResult(null);
    try {
      const added = await addChannelModels(channelId, models);
      // 无论新增还是并发冲突跳过，本次候选都不再允许重复提交。
      setItems(previous =>
        previous.map(candidate =>
          requestedIds.has(candidate.upstream_model_id)
            ? {...candidate, already_added: true}
            : candidate,
        ),
      );
      setSelected(new Set());
      setResult(added);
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

  return (
    <Flex vertical gap={token.marginMD}>
      <Alert
        type="info"
        showIcon
        title="同步只读取上游候选，不会自动添加模型或改变渠道状态。"
        description="Anthropic、未知协议或同步失败时，可使用下方手动添加。"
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
          style={{width: 240}}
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
          style={{width: 140}}
        />
        <Button
          loading={adding}
          disabled={syncing || selectedCandidates.length === 0}
          onClick={addSelected}>
          添加所选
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
      {(syncing || items.length > 0) && (
        <DataTable<ChannelModelCandidate>
          rowKey="upstream_model_id"
          size="compact"
          loading={syncing}
          pagination={false}
          emptyText="没有符合当前搜索或筛选条件的候选。"
          dataSource={filtered}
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
              width: 56,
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
            },
            {
              title: '目录状态',
              key: 'already_added',
              width: 112,
              render: (_, candidate) => (
                <Tag color={candidate.already_added ? 'default' : 'processing'}>
                  {candidate.already_added ? '已添加' : '未添加'}
                </Tag>
              ),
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

function formatFailure(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
