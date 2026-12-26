import {useQuery, useQueryClient} from '@tanstack/react-query';
import {App, Button, Card, Descriptions, Flex, Popover, Space, Switch, Tooltip, Typography, theme} from 'antd';
import {useId, useState} from 'react';
import {listAdminModels, updateModelDefaults, type AdminModel, type AdminModelState} from '@/api/model';
import {ApiRequestError, formatApiError} from '@/api/http';
import DataTable, {numericCell} from '@/components/DataTable';
import ModelIcon from '@/components/ModelIcon';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import ModelConfigDrawer from './ModelConfigDrawer';
import {thinkingLevelLabel} from './thinkingLevels';

const STATE_VIEW: Record<AdminModelState, {label: string; status: string}> = {
  disabled: {label: '已下架', status: 'retired'},
  pending_config: {label: '待配置', status: 'pending'},
  missing_channel: {label: '缺渠道', status: 'pending'},
  missing_price: {label: '缺价格', status: 'pending'},
  price_profile_mismatch: {label: '价格版本待重发', status: 'pending'},
  price_incomplete: {label: '价格维度未补齐', status: 'pending'},
  missing_coefficient: {label: '系数未填', status: 'pending'},
  embedding_dimension_incomplete: {label: '向量维度未补齐', status: 'pending'},
  model_unknown: {label: '模型用途未确定', status: 'pending'},
  ready: {label: '可用', status: 'published'},
};

export default function ModelsPage() {
  const {token} = theme.useToken();
  const {message, modal} = App.useApp();
  const queryClient = useQueryClient();
  const models = useQuery({queryKey: ['admin-models'], queryFn: listAdminModels});
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [availabilityPending, setAvailabilityPending] = useState<string | null>(null);
  const selected = models.data?.find(model => model.model_id === selectedModelId) ?? null;

  const changeAvailability = async (model: AdminModel, next: boolean) => {
    setAvailabilityPending(model.model_id);
    try {
      await updateModelDefaults(model.model_id, {
        is_available: next,
        default_level: model.default_level_override ?? null,
      });
      message.success(next ? '模型已上架' : '模型已下架');
      void queryClient.invalidateQueries({queryKey: ['admin-models']});
    } catch (cause) {
      message.error(formatFailure(cause, '上架状态更新失败，请稍后重试'));
    } finally {
      setAvailabilityPending(null);
    }
  };

  const toggleAvailability = (model: AdminModel, checked: boolean) => {
    if (!checked) {
      modal.confirm({
        title: `下架${model.label}？`,
        content: '新调用预检与网关准入将拒绝该模型；已发出的上游请求按现有规则收尾。',
        okText: '下架',
        cancelText: '取消',
        okButtonProps: {danger: true, autoInsertSpace: false},
        cancelButtonProps: {autoInsertSpace: false},
        onOk: () => changeAvailability(model, false),
      });
      return;
    }
    void changeAvailability(model, true);
  };

  return (
    <>
      <PageHeader
        title="模型配置"
        description="集中维护模型上架、默认体验、用户价格与高级财务选项；适配元数据由系统只读提供。"
      />
      {models.isError && (
        <Card style={{marginBottom: token.marginLG}}>
          <Typography.Text type="danger">
            {formatFailure(models.error, '模型列表加载失败，请稍后重试')}
          </Typography.Text>
        </Card>
      )}
      <DataTable<AdminModel>
        rowKey="model_id"
        loading={models.isLoading}
        dataSource={models.data ?? []}
        emptyText="暂无模型配置"
        scroll={{x: 1220}}
        columns={[
          {
            title: '模型',
            dataIndex: 'label',
            key: 'model',
            width: 220,
            ellipsis: true,
            render: (label: string, model) => (
              <Flex vertical gap={token.marginXXS}>
                <Flex align="center" gap={token.marginSM}>
                  <ModelIcon iconUrl={model.icon_url} size={24} />
                  <Typography.Text strong>{label}</Typography.Text>
                </Flex>
                <Typography.Text type="secondary" ellipsis>
                  {model.model_id}
                </Typography.Text>
              </Flex>
            ),
          },
          {
            title: '状态',
            dataIndex: 'state',
            key: 'state',
            width: 120,
            render: (_state: AdminModelState, model: AdminModel) => {
              const {label, status} = STATE_VIEW[model.state];
              const tag = <StatusTag status={status} label={label} />;
              if (!model.state_reason) {
                return tag;
              }
              return (
                <Tooltip title={model.state_reason}>
                  <span tabIndex={0} aria-label={`${label}：${model.state_reason}`}>{tag}</span>
                </Tooltip>
              );
            },
          },
          {
            title: '上架',
            key: 'availability',
            width: 88,
            render: (_, model) => (
              model.model_purpose !== 'chat' || model.model_purpose === undefined ? (
                <Typography.Text type="secondary" aria-label={`上架不适用 ${model.label}`}>—</Typography.Text>
              ) : (
                <Switch
                  aria-label={`上架状态 ${model.label}`}
                  size="small"
                  checked={model.is_available}
                  loading={availabilityPending === model.model_id}
                  onChange={checked => toggleAvailability(model, checked)}
                />
              )
            ),
          },
          {
            title: '默认思考',
            dataIndex: 'default_level',
            key: 'default_level',
            width: 110,
            render: (value: string) => (value ? thinkingLevelLabel(value) : '—'),
          },
          {
            title: '当前价格摘要',
            key: 'price',
            width: 330,
            render: (_, model) => <PriceSummary model={model} />,
          },
          {
            title: '可路由渠道',
            key: 'channels',
            width: 150,
            align: 'right',
            onCell: numericCell,
            render: (_, model) => (
              <Flex vertical gap={token.marginXXS}>
                <Typography.Text>{model.channel_ids.length} 个渠道</Typography.Text>
                {model.channel_ids.length > 0 && (
                  <Typography.Text type="secondary" ellipsis>
                    {model.channel_ids.join('、')}
                  </Typography.Text>
                )}
              </Flex>
            ),
          },
          {
            title: '操作',
            key: 'actions',
            width: 90,
            fixed: 'right',
            render: (_, model) => (
              <Button type="link" onClick={() => setSelectedModelId(model.model_id)}>
                配置
              </Button>
            ),
          },
        ]}
      />
      <ModelConfigDrawer
        key={selected?.model_id ?? 'closed'}
        open={selected !== null}
        model={selected}
        onClose={() => setSelectedModelId(null)}
        onSaved={() => {
          setSelectedModelId(null);
          void queryClient.invalidateQueries({queryKey: ['admin-models']});
        }}
        onRefresh={() => void queryClient.invalidateQueries({queryKey: ['admin-models']})}
      />
    </>
  );
}

function PriceSummary({model}: {model: AdminModel}) {
  const {token} = theme.useToken();
  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const profile = model.billing_profile ?? model.provider_price?.billing_profile ?? 'unknown';
  const inputOnly = profile === 'embedding_input' || profile === 'rerank_input' || profile === 'decision_input';
  const hasPlatformPrice = inputOnly
    ? model.input_uncached_credits_per_mtok != null
    : model.input_uncached_credits_per_mtok != null
      && model.output_credits_per_mtok != null
      && model.cache_read_credits_per_mtok != null
      && model.cache_write_credits_per_mtok != null;
  if (!hasPlatformPrice) {
    return (
      <Space size={token.marginXXS}>
        <Typography.Text type="secondary">价格未配置</Typography.Text>
        {model.upcoming_effective_from && <StatusTag status="pending" label="待生效" />}
      </Space>
    );
  }
  return (
    <Flex vertical gap={token.marginXXS}>
      <Typography.Text>
        {inputOnly
          ? `输入 ${formatPrice(model.input_uncached_credits_per_mtok)} 积分/百万 token`
          : `输入 ${formatPrice(model.input_uncached_credits_per_mtok)} / 输出 ${formatPrice(model.output_credits_per_mtok)} 积分/百万 token`}
      </Typography.Text>
      {inputOnly && (
        <Typography.Text type="secondary">
          缓存读/缓存写/输出不适用 · Batch 未接入
        </Typography.Text>
      )}
      <Space size={token.marginXXS}>
        <Popover
          id={detailsId}
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          trigger={['hover', 'focus']}
          destroyOnHidden
          title="平台价详情"
          content={
            <Descriptions
              size="small"
              column={1}
              items={inputOnly ? [
                {key: 'input', label: '输入（实时）/百万 token', children: formatPrice(model.input_uncached_credits_per_mtok)},
                {key: 'cache_read', label: '缓存命中/百万 token', children: '不适用'},
                {key: 'cache_write', label: '缓存写入/百万 token', children: '不适用'},
                {key: 'output', label: '输出/百万 token', children: '不适用'},
                {key: 'thinking', label: '思考模式输出/百万 token', children: '不适用'},
                {key: 'batch', label: 'Batch', children: 'Batch 未接入'},
                {key: 'minimum', label: '最低计费', children: formatPrice(model.min_charge_credits)},
              ] : [
                {key: 'input', label: '输入（缓存未命中）/百万 token', children: formatPrice(model.input_uncached_credits_per_mtok)},
                {key: 'output', label: '输出/百万 token', children: formatPrice(model.output_credits_per_mtok)},
                {key: 'cache_read', label: '缓存命中/百万 token', children: formatPrice(model.cache_read_credits_per_mtok)},
                {key: 'cache_write', label: '缓存写入/百万 token', children: formatPrice(model.cache_write_credits_per_mtok)},
                {key: 'thinking', label: '思考模式输出/百万 token', children: formatPrice(model.thinking_output_credits_per_mtok)},
                {key: 'minimum', label: '最低计费', children: formatPrice(model.min_charge_credits)},
              ]}
            />
          }>
          <Button
            type="link"
            size="small"
            htmlType="button"
            aria-expanded={detailsOpen}
            aria-controls={detailsId}
            onClick={() => setDetailsOpen(true)}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                setDetailsOpen(false);
              }
            }}>
            查看价格详情
          </Button>
        </Popover>
        {model.upcoming_effective_from && <StatusTag status="pending" label="待生效" />}
      </Space>
    </Flex>
  );
}

function formatPrice(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : String(value);
}

function formatFailure(cause: unknown, fallback: string): string {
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
