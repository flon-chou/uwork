import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Button, Card, Descriptions, Flex, Popover, Space, Typography, theme} from 'antd';
import {useId, useState} from 'react';
import {listAdminModels, type AdminModel, type AdminModelState} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable, {numericCell} from '@/components/DataTable';
import ModelIcon from '@/components/ModelIcon';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import ModelConfigDrawer from './ModelConfigDrawer';

const STATE_VIEW: Record<AdminModelState, {label: string; status: string}> = {
  disabled: {label: '已下架', status: 'retired'},
  pending_config: {label: '待配置', status: 'pending'},
  missing_channel: {label: '缺渠道', status: 'pending'},
  missing_price: {label: '缺价格', status: 'pending'},
  price_incomplete: {label: '价格维度未补齐', status: 'pending'},
  missing_coefficient: {label: '系数未填', status: 'pending'},
  ready: {label: '可用', status: 'published'},
};

export default function ModelsPage() {
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const models = useQuery({queryKey: ['admin-models'], queryFn: listAdminModels});
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const selected = models.data?.find(model => model.model_id === selectedModelId) ?? null;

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
        scroll={{x: 1130}}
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
            render: (state: AdminModelState) => (
              <StatusTag status={STATE_VIEW[state].status} label={STATE_VIEW[state].label} />
            ),
          },
          {
            title: '默认思考',
            dataIndex: 'default_level',
            key: 'default_level',
            width: 110,
            render: (value: string) => value || '—',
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
  const hasPlatformPrice =
    model.input_uncached_credits_per_ktok != null
    && model.output_credits_per_ktok != null
    && model.cache_read_credits_per_ktok != null
    && model.cache_write_credits_per_ktok != null;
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
        {`输入 ${formatPrice(model.input_uncached_credits_per_ktok)} / 输出 ${formatPrice(model.output_credits_per_ktok)} 积分/千 token`}
      </Typography.Text>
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
              items={[
                {key: 'input', label: '输入（缓存未命中）/千 token', children: formatPrice(model.input_uncached_credits_per_ktok)},
                {key: 'output', label: '输出/千 token', children: formatPrice(model.output_credits_per_ktok)},
                {key: 'cache_read', label: '缓存命中/千 token', children: formatPrice(model.cache_read_credits_per_ktok)},
                {key: 'cache_write', label: '缓存写入/千 token', children: formatPrice(model.cache_write_credits_per_ktok)},
                {key: 'thinking', label: '思考模式输出/千 token', children: formatPrice(model.thinking_output_credits_per_ktok)},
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
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
