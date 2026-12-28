import {Alert, App, Button, Checkbox, Flex, Modal, Typography} from 'antd';
import {useState} from 'react';
import {
  confirmModelSyncDiff,
  resyncChannelModels,
  type ModelCapability,
  type ModelResyncResult,
  type ModelSyncDiff,
} from '@/api/model';
import {ApiRequestError, formatApiError} from '@/api/http';
import DataTable from '@/components/DataTable';
import {capabilityText} from './modelCapabilities';
import {thinkingLevelLabel} from './thinkingLevels';

const FIELD_LABELS: Record<string, string> = {
  capabilities: '能力标签', thinking_levels: '支持档位', context_window: '上下文窗口',
  max_output_tokens: '最大输出', embedding_dimensions: '向量维度',
  max_input_tokens: '最大输入',
  max_reasoning_tokens: '思考上限', reasoning_max_input_tokens: '思考最大输入', reasoning_max_output_tokens: '思考最大输出',
  name: '名称', description: '描述', provider: '模型作者', inference_provider: '推理供应商',
  request_modality: '输入模态', response_modality: '输出模态', features: '特性', published_time: '发布时间',
  equivalent_snapshot: '等价快照', offline_info: '下线信息', prices: '供应商原价',
};

interface PriceDimensionSummary {
  state?: string;
  price?: string | null;
}

function dimensionText(dimension: PriceDimensionSummary | undefined): string {
  if (!dimension || dimension.state === 'missing') return '未提供';
  if (dimension.state === 'declared_free') return '不收费';
  return dimension.price ?? '—';
}

function priceSummaryText(value: unknown): string {
  if (value === null || value === undefined) return '未发布';
  const summary = value as {
    currency?: string;
    price_unit?: string;
    input_uncached?: PriceDimensionSummary;
    cache_read?: PriceDimensionSummary;
    cache_write?: PriceDimensionSummary;
    output?: PriceDimensionSummary;
    thinking_output_price?: string | null;
    tiers?: unknown[];
    time_bands?: unknown[];
  };
  const parts = [
    `${summary.currency ?? '—'}/${summary.price_unit ?? '—'}`,
    `输入 ${dimensionText(summary.input_uncached)}`,
    `缓存命中 ${dimensionText(summary.cache_read)}`,
    `缓存写入 ${dimensionText(summary.cache_write)}`,
    `输出 ${dimensionText(summary.output)}`,
  ];
  if (summary.thinking_output_price !== null && summary.thinking_output_price !== undefined) {
    parts.push(`思考输出 ${summary.thinking_output_price}`);
  }
  if ((summary.tiers?.length ?? 0) > 0) parts.push(`${summary.tiers!.length} 档阶梯`);
  if ((summary.time_bands?.length ?? 0) > 0) parts.push(`${summary.time_bands!.length} 个忙时时段`);
  return parts.join('，');
}

function thinkingLevelsDisplay(value: unknown): string {
  const data = value as {levels?: string[] | null; default?: string | null} | null | undefined;
  if (!data) return '上游未提供';
  const levels = data.levels == null
    ? '上游未提供'
    : data.levels.length === 0 ? '明确无档位' : data.levels.map(level => thinkingLevelLabel(level)).join('、');
  return `支持档位 ${levels}，默认档 ${thinkingLevelLabel(data.default)}`;
}

function displayValue(field: string, value: unknown): string {
  if (field === 'capabilities') return capabilityText((value as {norm?: ModelCapability[] | null})?.norm);
  if (field === 'prices') return priceSummaryText(value);
  if (field === 'thinking_levels') return thinkingLevelsDisplay(value);
  if (value == null) return '上游未提供';
  if (typeof value === 'number') return value.toLocaleString();
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function failureText(cause: unknown) {
  const failure = formatApiError(cause, '重新同步失败');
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

export default function ModelResyncButton({channelId, disabled, onSynced}: {
  channelId: string; disabled?: boolean; onSynced: () => void;
}) {
  const {message} = App.useApp();
  const [diffs, setDiffs] = useState<ModelSyncDiff[] | null>(null);
  const [missing, setMissing] = useState<ModelResyncResult['missing_models']>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allKeys = diffs
    ? diffs.flatMap(diff => diff.items.map(item => `${diff.id}/${item.field}`))
    : [];
  const allSelected = allKeys.length > 0 && allKeys.every(key => selected.has(key));
  const someSelected = allKeys.some(key => selected.has(key)) && !allSelected;
  const sync = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await resyncChannelModels(channelId);
      const changed = result.diffs.filter(diff => diff.items.length > 0);
      if (changed.length === 0 && result.missing_models.length === 0) {
        setDiffs(null);
        setMissing([]);
        setSelected(new Set());
        message.info('上游无变化');
        return;
      }
      setDiffs(changed);
      setMissing(result.missing_models);
      setSelected(new Set());
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!diffs) return;
    setBusy(true);
    setError(null);
    try {
      for (const diff of diffs) {
        await confirmModelSyncDiff(diff.id, diff.items.filter(item => selected.has(`${diff.id}/${item.field}`)).map(item => item.field));
        setDiffs(previous => previous?.filter(item => item.id !== diff.id) ?? null);
      }
      setDiffs(null);
      onSynced();
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
    }
  };
  return <>
    <Button onClick={sync} loading={busy && diffs === null} disabled={disabled}>重新同步</Button>
    {error && diffs === null && <Alert type="error" title={error} />}
    <Modal title="确认上游变化" open={diffs !== null} width={880} onCancel={() => setDiffs(null)}
      onOk={confirm} okText="确认所选" confirmLoading={busy} closable={!busy}
      cancelButtonProps={{disabled: busy}}>
      <Flex vertical gap={12}>
        <Flex justify="space-between" align="center" wrap gap={8}>
          <Typography.Text type="secondary">仅选中的上游字段生效；未选项不应用，运营维护值保持不变。</Typography.Text>
          <Checkbox
            aria-label="全选全部差异"
            checked={allSelected}
            indeterminate={someSelected}
            disabled={busy || allKeys.length === 0}
            onChange={event => setSelected(event.target.checked ? new Set(allKeys) : new Set())}>
            全选
          </Checkbox>
        </Flex>
        {missing.length > 0 && <Alert type="warning" title={`上游列表未返回 ${missing.length} 个模型，未生成差异，快照与运营值保持不变：${
          missing.map(model => model.model_id).join('、')}`} />}
        {error && <Alert type="error" title={error} />}
        <div style={{maxHeight: 'min(58vh, 560px)', overflowY: 'auto', paddingRight: 'var(--ant-padding-xxs)'}}>
          <Flex vertical gap={16}>
            {diffs?.map(diff => <Flex vertical gap={8} key={diff.id}>
              <Flex justify="space-between" align="center" gap={8}>
                <Typography.Text strong code>{diff.model_id}</Typography.Text>
                <Checkbox
                  aria-label={`全选 ${diff.model_id}`}
                  disabled={busy || diff.items.length === 0}
                  checked={diff.items.length > 0 && diff.items.every(item => selected.has(`${diff.id}/${item.field}`))}
                  indeterminate={diff.items.some(item => selected.has(`${diff.id}/${item.field}`))
                    && !diff.items.every(item => selected.has(`${diff.id}/${item.field}`))}
                  onChange={event => setSelected(previous => {
                    const next = new Set(previous);
                    for (const item of diff.items) {
                      const key = `${diff.id}/${item.field}`;
                      if (event.target.checked) next.add(key); else next.delete(key);
                    }
                    return next;
                  })}>
                  全选该模型
                </Checkbox>
              </Flex>
              <DataTable rowKey="field" dataSource={diff.items} pagination={false} size="compact" emptyText="没有变化"
                scroll={{x: 800}} columns={[
                  {title: '确认', key: 'selected', width: 64, render: (_, item) => <Checkbox
                    aria-label={`${diff.model_id} ${FIELD_LABELS[item.field] ?? item.field}`}
                    disabled={busy} checked={selected.has(`${diff.id}/${item.field}`)} onChange={event => setSelected(previous => {
                      const next = new Set(previous);
                      if (event.target.checked) next.add(`${diff.id}/${item.field}`); else next.delete(`${diff.id}/${item.field}`);
                      return next;
                    })} />},
                  {title: '字段', key: 'field', width: 150, render: (_, item) => FIELD_LABELS[item.field] ?? item.field},
                  {title: '当前上游值', key: 'before', width: 250, ellipsis: true, render: (_, item) => displayValue(item.field, item.before)},
                  {title: '新上游值', key: 'after', width: 250, ellipsis: true, render: (_, item) => displayValue(item.field, item.after)},
                  {title: '运营维护', key: 'operator', width: 146, render: (_, item) => item.operator_maintained ? '保留运营值' : '—'},
                ]} />
            </Flex>)}
          </Flex>
        </div>
      </Flex>
    </Modal>
  </>;
}
