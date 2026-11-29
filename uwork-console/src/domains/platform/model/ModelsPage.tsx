import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Button, Card, Descriptions, Flex, Popover, Space, Typography, theme} from 'antd';
import {useId, useState} from 'react';
import {listAdminModels, type AdminModel, type AdminModelState} from '@/api/model';
import {formatApiError} from '@/api/http';
import DataTable, {numericCell} from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import ModelConfigDrawer from './ModelConfigDrawer';
import {referencePriceDisplay} from './pricingMath';

const STATE_VIEW: Record<AdminModelState, {label: string; status: string}> = {
  disabled: {label: '已下架', status: 'retired'},
  pending_config: {label: '待配置', status: 'pending'},
  missing_metadata: {label: '待适配', status: 'failed'},
  missing_channel: {label: '缺渠道', status: 'pending'},
  missing_price: {label: '缺价格', status: 'pending'},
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
                <Typography.Text strong>{label}</Typography.Text>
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
            title: '默认窗口',
            dataIndex: 'default_window_tokens',
            key: 'default_window_tokens',
            width: 110,
            align: 'right',
            onCell: numericCell,
            render: (value: number | null) => (value == null ? '—' : `${Math.round(value / 1000)}K`),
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
  if (model.reference_price_credits_per_ktok == null) {
    return (
      <Space size={token.marginXXS}>
        <Typography.Text type="secondary">价格未配置</Typography.Text>
        {model.upcoming_effective_from && <StatusTag status="pending" label="待生效" />}
      </Space>
    );
  }
  return (
    <Flex vertical gap={token.marginXXS}>
      <Typography.Text>{referencePriceDisplay(model.reference_price_credits_per_ktok)}</Typography.Text>
      <Space size={token.marginXXS}>
        <Popover
          id={detailsId}
          open={detailsOpen}
          onOpenChange={setDetailsOpen}
          trigger={['hover', 'focus']}
          destroyOnHidden
          title="价格详情"
          content={
            <Descriptions
              size="small"
              column={1}
              items={[
                {key: 'input', label: '输入/千 token', children: model.input_credits_per_ktok ?? '—'},
                {key: 'output', label: '输出/千 token', children: model.output_credits_per_ktok ?? '—'},
                {
                  key: 'cache_read',
                  label: '缓存读/千 token',
                  children: model.cache_read_credits_per_ktok ?? '—',
                },
                {
                  key: 'cache_write',
                  label: '缓存写/千 token',
                  children: model.cache_write_credits_per_ktok ?? '—',
                },
                {key: 'minimum', label: '最低计费', children: model.min_charge_credits ?? '—'},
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

function formatFailure(cause: unknown, fallback: string): string {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
