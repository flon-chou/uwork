import {CONTROLS} from '@/theme/controls';
import {
  AutoComplete,
  Collapse,
  Descriptions,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Typography,
} from 'antd';
import {useEffect} from 'react';
import type {AdminModel, ProviderCost, ProviderPricePublishInput} from '@/api/model';
import DataTable from '@/components/DataTable';
import {effectiveFrom} from './ModelPriceForm';

type EffectiveMode = 'immediate' | 'scheduled';

export interface ProviderCostValues {
  cost_provider: string;
  cost_input_per_mtok: number;
  cost_output_per_mtok: number;
  cost_cache_read_per_mtok: number;
  cost_cache_write_per_mtok: number;
  cost_effective_mode: EffectiveMode;
  cost_effective_at: string;
  cost_effective_to: string;
}

const COST_FIELDS = [
  {name: 'cost_input_per_mtok', label: '输入成本（元/百万 token）'},
  {name: 'cost_output_per_mtok', label: '输出成本（元/百万 token）'},
  {name: 'cost_cache_read_per_mtok', label: '缓存读取成本（元/百万 token）'},
  {name: 'cost_cache_write_per_mtok', label: '缓存写入成本（元/百万 token）'},
] as const;

export function providerCostInitialValues(model: AdminModel): ProviderCostValues {
  const cost = model.provider_costs.find(item => item.provider === model.provider) ?? model.provider_costs[0];
  return {
    cost_provider: cost?.provider ?? model.provider,
    cost_input_per_mtok: cost?.input_per_mtok ?? 0,
    cost_output_per_mtok: cost?.output_per_mtok ?? 0,
    cost_cache_read_per_mtok: cost?.cache_read_per_mtok ?? 0,
    cost_cache_write_per_mtok: cost?.cache_write_per_mtok ?? 0,
    cost_effective_mode: 'immediate',
    cost_effective_at: '',
    cost_effective_to: toDateTimeLocal(cost?.effective_to),
  };
}

export function hasProviderCostChanges(model: AdminModel, values: ProviderCostValues): boolean {
  const current = model.provider_costs.find(item => item.provider === values.cost_provider);
  return (
    values.cost_provider !== (current?.provider ?? model.provider) ||
    values.cost_input_per_mtok !== (current?.input_per_mtok ?? 0) ||
    values.cost_output_per_mtok !== (current?.output_per_mtok ?? 0) ||
    values.cost_cache_read_per_mtok !== (current?.cache_read_per_mtok ?? 0) ||
    values.cost_cache_write_per_mtok !== (current?.cache_write_per_mtok ?? 0) ||
    values.cost_effective_mode !== 'immediate' ||
    values.cost_effective_at !== '' ||
    values.cost_effective_to !== toDateTimeLocal(current?.effective_to)
  );
}

export function buildProviderCostInput(
  model: AdminModel,
  values: ProviderCostValues,
): ProviderPricePublishInput {
  return {
    provider: values.cost_provider,
    model_id: model.model_id,
    currency: 'CNY',
    input_per_mtok: values.cost_input_per_mtok,
    output_per_mtok: values.cost_output_per_mtok,
    cache_read_per_mtok: values.cost_cache_read_per_mtok,
    cache_write_per_mtok: values.cost_cache_write_per_mtok,
    effective_from: effectiveFrom(values.cost_effective_mode, values.cost_effective_at),
    effective_to: values.cost_effective_to ? new Date(values.cost_effective_to).toISOString() : null,
  };
}

export default function ProviderCostForm({model}: {model: AdminModel}) {
  const form = Form.useFormInstance();
  const provider = Form.useWatch('cost_provider');
  const effectiveMode = Form.useWatch('cost_effective_mode');
  const providers = Array.from(
    new Set([model.provider, ...model.provider_costs.map(cost => cost.provider)].filter(Boolean)),
  );

  useEffect(() => {
    const current = model.provider_costs.find(cost => cost.provider === provider);
    form.setFieldsValue({
      cost_input_per_mtok: current?.input_per_mtok ?? 0,
      cost_output_per_mtok: current?.output_per_mtok ?? 0,
      cost_cache_read_per_mtok: current?.cache_read_per_mtok ?? 0,
      cost_cache_write_per_mtok: current?.cache_write_per_mtok ?? 0,
      cost_effective_mode: 'immediate',
      cost_effective_at: '',
      cost_effective_to: toDateTimeLocal(current?.effective_to),
    });
  }, [form, model.provider_costs, provider]);

  return (
    <Collapse
      size="small"
      items={[
        {
          key: 'provider-cost',
          label: '供应商成本价',
          children: (
            <Flex vertical gap={16}>
              <Typography.Text type="secondary">
                仅供内部成本与毛利核算，不与用户售价混排；候选渠道缺少生效成本价时不可路由。
              </Typography.Text>
              {model.provider_costs.length > 0 && (
                <DataTable<ProviderCost>
                  rowKey={cost => `${cost.provider}-${cost.effective_from}`}
                  size="compact"
                  pagination={false}
                  sticky={false}
                  dataSource={model.provider_costs}
                  columns={[
                    {title: '供应商', dataIndex: 'provider', key: 'provider', ellipsis: true},
                    {
                      title: '四维成本（元/百万 token）',
                      key: 'prices',
                      render: (_, cost) =>
                        `${cost.input_per_mtok} / ${cost.output_per_mtok} / ${cost.cache_read_per_mtok} / ${cost.cache_write_per_mtok}`,
                    },
                    {
                      title: '生效时间',
                      key: 'effective',
                      render: (_, cost) =>
                        `${formatInstant(cost.effective_from)}${cost.effective_to ? ` ～ ${formatInstant(cost.effective_to)}` : ''}`,
                    },
                  ]}
                />
              )}
              <Flex gap={16} wrap>
                <Form.Item
                  name="cost_provider"
                  label="供应商"
                  rules={[{required: true, message: '请输入或选择供应商'}]}>
                  <AutoComplete
                    options={providers.map(value => ({value}))}
                    placeholder="选择或输入供应商标识"
                    style={{width: CONTROLS.inputXl}}
                  />
                </Form.Item>
                <Form.Item label="币种">
                  <Typography.Text>CNY</Typography.Text>
                </Form.Item>
              </Flex>
              <Flex gap={16} wrap>
                {COST_FIELDS.map(field => (
                  <Form.Item
                    key={field.name}
                    name={field.name}
                    label={field.label}
                    rules={[{required: true, message: `请输入${field.label}`}]}
                    style={{flex: '1 1 220px', minWidth: 0}}>
                    <InputNumber min={0} step={0.01} style={{width: '100%'}} />
                  </Form.Item>
                ))}
              </Flex>
              <Form.Item name="cost_effective_mode" label="生效方式">
                <Radio.Group
                  options={[
                    {value: 'immediate', label: '立即生效'},
                    {value: 'scheduled', label: '指定时间'},
                  ]}
                />
              </Form.Item>
              {effectiveMode === 'scheduled' && (
                <Form.Item
                  name="cost_effective_at"
                  label="成本价生效时间"
                  preserve={false}
                  rules={[{required: true, message: '请选择成本价生效时间'}]}>
                  <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
                </Form.Item>
              )}
              <Form.Item name="cost_effective_to" label="成本价结束时间">
                <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
              </Form.Item>
              <Descriptions
                size="small"
                column={1}
                items={[{key: 'model', label: '模型标识', children: model.model_id}]}
              />
            </Flex>
          ),
        },
      ]}
    />
  );
}

function toDateTimeLocal(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function formatInstant(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}
