import {CONTROLS} from '@/theme/controls';
import {
  Alert,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Typography,
} from 'antd';
import type {
  AdminModel,
  ModelPricePublishInput,
  PriceDimensionState,
  PriceTierView,
  PriceTimeBandView,
  ProviderPricePublishInput,
} from '@/api/model';

export type EffectiveMode = 'immediate' | 'scheduled';

export interface ProviderPriceValues {
  currency: string;
  price_unit: string;
  input_uncached_state: PriceDimensionState;
  input_uncached_price: number | null;
  cache_read_state: PriceDimensionState;
  cache_read_price: number | null;
  cache_write_state: PriceDimensionState;
  cache_write_price: number | null;
  output_state: PriceDimensionState;
  output_price: number | null;
  thinking_output_price: number | null;
  tiers: PriceTierView[];
  time_bands: PriceTimeBandView[];
}

export interface PlatformPriceValues {
  coefficient: number | null;
  exchange_ratio: number | null;
  min_charge_credits: number;
  price_effective_mode: EffectiveMode;
  price_effective_at: string;
}

const DIMENSIONS = [
  {key: 'input_uncached', label: '输入（缓存未命中）'},
  {key: 'cache_read', label: '缓存命中'},
  {key: 'cache_write', label: '缓存写入'},
  {key: 'output', label: '输出'},
] as const;

const STATE_OPTIONS: Array<{value: PriceDimensionState; label: string}> = [
  {value: 'priced', label: '有价（含明确 0＝真免费）'},
  {value: 'missing', label: '未提供待补齐（告警）'},
  {value: 'declared_free', label: '运营声明不收费'},
];

const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export function providerPriceInitialValues(model: AdminModel): ProviderPriceValues {
  const provider = model.provider_price;
  return {
    currency: provider?.currency ?? '',
    price_unit: provider?.price_unit ?? '',
    input_uncached_state: provider?.input_uncached_state ?? 'missing',
    input_uncached_price: provider?.input_uncached_price ?? null,
    cache_read_state: provider?.cache_read_state ?? 'missing',
    cache_read_price: provider?.cache_read_price ?? null,
    cache_write_state: provider?.cache_write_state ?? 'missing',
    cache_write_price: provider?.cache_write_price ?? null,
    output_state: provider?.output_state ?? 'missing',
    output_price: provider?.output_price ?? null,
    thinking_output_price: provider?.thinking_output_price ?? null,
    tiers: provider?.tiers ?? [],
    time_bands: provider?.time_bands ?? [],
  };
}

export function platformPriceInitialValues(model: AdminModel): PlatformPriceValues {
  return {
    coefficient: model.coefficient,
    exchange_ratio: model.exchange_ratio,
    min_charge_credits: model.min_charge_credits ?? 0,
    price_effective_mode: 'immediate',
    price_effective_at: '',
  };
}

function normalizeProvider(values: ProviderPriceValues): ProviderPriceValues {
  return {
    currency: (values.currency ?? '').trim().toUpperCase(),
    price_unit: (values.price_unit ?? '').trim(),
    input_uncached_state: values.input_uncached_state ?? 'missing',
    input_uncached_price: values.input_uncached_state === 'priced' ? values.input_uncached_price ?? null : null,
    cache_read_state: values.cache_read_state ?? 'missing',
    cache_read_price: values.cache_read_state === 'priced' ? values.cache_read_price ?? null : null,
    cache_write_state: values.cache_write_state ?? 'missing',
    cache_write_price: values.cache_write_state === 'priced' ? values.cache_write_price ?? null : null,
    output_state: values.output_state ?? 'missing',
    output_price: values.output_state === 'priced' ? values.output_price ?? null : null,
    thinking_output_price: values.thinking_output_price ?? null,
    tiers: values.tiers ?? [],
    time_bands: values.time_bands ?? [],
  };
}

export function hasProviderPriceChanges(model: AdminModel, values: ProviderPriceValues): boolean {
  const current = model.provider_price;
  const next = normalizeProvider(values);
  if (!current) {
    return Boolean(
      next.currency
      || next.price_unit
      || next.input_uncached_state !== 'missing'
      || next.cache_read_state !== 'missing'
      || next.cache_write_state !== 'missing'
      || next.output_state !== 'missing'
      || next.thinking_output_price !== null
      || next.tiers.length > 0
      || next.time_bands.length > 0,
    );
  }
  const baseline = normalizeProvider({
    currency: current.currency,
    price_unit: current.price_unit,
    input_uncached_state: current.input_uncached_state,
    input_uncached_price: current.input_uncached_price,
    cache_read_state: current.cache_read_state,
    cache_read_price: current.cache_read_price,
    cache_write_state: current.cache_write_state,
    cache_write_price: current.cache_write_price,
    output_state: current.output_state,
    output_price: current.output_price,
    thinking_output_price: current.thinking_output_price,
    tiers: current.tiers,
    time_bands: current.time_bands,
  });
  return JSON.stringify(baseline) !== JSON.stringify(next);
}

export function hasPlatformPriceChanges(model: AdminModel, values: PlatformPriceValues): boolean {
  return (
    values.coefficient !== (model.coefficient ?? null)
    || values.exchange_ratio !== (model.exchange_ratio ?? null)
    || values.min_charge_credits !== (model.min_charge_credits ?? 0)
    || values.price_effective_mode !== 'immediate'
    || values.price_effective_at !== ''
  );
}

export function validateProviderPriceValues(values: ProviderPriceValues): string | null {
  const next = normalizeProvider(values);
  if (!/^[A-Z]{3}$/.test(next.currency)) {
    return '请输入三位大写真实币种代码（如 USD、CNY）';
  }
  if (!next.price_unit) {
    return '请输入原价真实单位（如每百万 tokens）';
  }
  const dimensionValues: Array<{label: string; state: PriceDimensionState; price: number | null}> = [
    {label: '输入（缓存未命中）', state: next.input_uncached_state, price: next.input_uncached_price},
    {label: '缓存命中', state: next.cache_read_state, price: next.cache_read_price},
    {label: '缓存写入', state: next.cache_write_state, price: next.cache_write_price},
    {label: '输出', state: next.output_state, price: next.output_price},
  ];
  for (const dimension of dimensionValues) {
    if (dimension.state === 'priced'
      && (dimension.price === null || !Number.isFinite(dimension.price) || dimension.price < 0)) {
      return `请输入${dimension.label}的非负原价（0 只表示真免费）`;
    }
  }
  if (next.thinking_output_price !== null && next.thinking_output_price < 0) {
    return '思考模式输出价不能为负';
  }
  for (const tier of next.tiers) {
    if (!tier.up_to_input_tokens || tier.up_to_input_tokens <= 0) {
      return '阶梯输入长度上限必须为正整数';
    }
    if (
      tier.input_uncached_price == null
      || tier.cache_read_price == null
      || tier.cache_write_price == null
      || tier.output_price == null
    ) {
      return '阶梯原价四维均须填写';
    }
  }
  for (const band of next.time_bands) {
    if (!band.band_name?.trim()) {
      return '忙闲时段名称必填';
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(band.band_start ?? '') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(band.band_end ?? '')) {
      return '忙闲时段起止须为 HH:mm 格式';
    }
    if (
      band.input_uncached_price == null
      || band.cache_read_price == null
      || band.cache_write_price == null
      || band.output_price == null
    ) {
      return '忙闲时段原价四维均须填写';
    }
  }
  return null;
}

export function validatePlatformPriceValues(values: PlatformPriceValues): string | null {
  if (values.coefficient === null || values.coefficient === undefined || values.coefficient <= 0) {
    return '模型系数必填且为正数（无缺省值、无全局默认）';
  }
  if (values.exchange_ratio === null || values.exchange_ratio === undefined || values.exchange_ratio <= 0) {
    return '兑换比例为显式输入占位，必填且为正数';
  }
  if (values.min_charge_credits < 0) {
    return '最低计费不能为负';
  }
  if (values.price_effective_mode === 'scheduled' && !values.price_effective_at) {
    return '请选择指定生效时间';
  }
  return null;
}

export function buildProviderPriceInput(model: AdminModel, values: ProviderPriceValues): ProviderPricePublishInput {
  const next = normalizeProvider(values);
  return {model_id: model.model_id, ...next};
}

export function buildModelPriceInput(model: AdminModel, values: PlatformPriceValues): ModelPricePublishInput {
  return {
    model_id: model.model_id,
    coefficient: values.coefficient as number,
    exchange_ratio: values.exchange_ratio as number,
    min_charge_credits: values.min_charge_credits ?? 0,
    effective_from: effectiveFrom(values.price_effective_mode, values.price_effective_at),
  };
}

export function effectiveFrom(mode: EffectiveMode, value: string): string {
  return mode === 'immediate' ? new Date().toISOString() : new Date(value).toISOString();
}

export interface PlatformPricePreview {
  input_uncached: number | null;
  cache_read: number | null;
  cache_write: number | null;
  output: number | null;
  thinking_output: number | null;
}

/** 平台价推导预览：原价 ÷ 1000 × 兑换比例 × 系数；missing 保持空，declared_free 按 0 计。 */
export function derivePlatformPreview(values: ProviderPriceValues & PlatformPriceValues): PlatformPricePreview | null {
  const factor = (Number(values.exchange_ratio) || 0) * (Number(values.coefficient) || 0) / 1000;
  if (!Number.isFinite(factor) || factor <= 0) {
    return null;
  }
  const convert = (state: PriceDimensionState, price: number | null): number | null => {
    if (state === 'missing') {
      return null;
    }
    if (state === 'declared_free') {
      return 0;
    }
    if (price === null || price === undefined || !Number.isFinite(price)) {
      return null;
    }
    return Number((price * factor).toFixed(6));
  };
  const outputState = values.output_state ?? 'missing';
  let thinking: number | null = null;
  if (values.thinking_output_price !== null && values.thinking_output_price !== undefined && outputState !== 'missing') {
    thinking = outputState === 'declared_free'
      ? 0
      : Number(((values.thinking_output_price ?? 0) * factor).toFixed(6));
  }
  return {
    input_uncached: convert(values.input_uncached_state, values.input_uncached_price),
    cache_read: convert(values.cache_read_state, values.cache_read_price),
    cache_write: convert(values.cache_write_state, values.cache_write_price),
    output: convert(outputState, values.output_price),
    thinking_output: thinking,
  };
}

export default function ProviderPriceForm({model}: {model: AdminModel}) {
  const form = Form.useFormInstance();
  const watched = Form.useWatch([], form) as Record<string, unknown> | undefined;
  const stateOf = (key: string): PriceDimensionState => {
    const value = watched?.[`${key}_state`];
    return value === 'priced' || value === 'declared_free' || value === 'missing' ? value : 'missing';
  };
  const hasMissing = DIMENSIONS.some(dimension => stateOf(dimension.key) === 'missing');
  return (
    <Flex vertical gap={16}>
      <Typography.Text type="secondary">
        按上游真实币种与单位原样录入（不写死 CNY、不做无凭据换算）；原价不记录来源。
        每维三态：有价（明确 0 只表示真免费）、未提供待补齐（告警，模型不可用）、运营显式声明不收费。
      </Typography.Text>
      {hasMissing && (
        <Alert
          type="warning"
          showIcon
          title="价格维度未补齐：模型不可用，请补齐原价或显式声明不收费"
        />
      )}
      <Flex gap={16} wrap>
        <Form.Item name="currency" label="币种">
          <Input placeholder="USD" maxLength={3} style={{width: CONTROLS.inputSm}} />
        </Form.Item>
        <Form.Item name="price_unit" label="原价单位">
          <Input placeholder="每百万 tokens" style={{width: CONTROLS.inputXl}} />
        </Form.Item>
      </Flex>
      {DIMENSIONS.map(dimension => {
        const state = stateOf(dimension.key);
        return (
          <Flex key={dimension.key} gap={16} wrap align="flex-end">
            <Form.Item name={`${dimension.key}_state`} label={`${dimension.label}状态`} style={{minWidth: CONTROLS.fieldMd}}>
              <Select options={STATE_OPTIONS} />
            </Form.Item>
            <Form.Item name={`${dimension.key}_price`} label={`${dimension.label}原价`}>
              <InputNumber
                min={0}
                step={0.01}
                disabled={state !== 'priced'}
                placeholder={state === 'declared_free' ? '声明不收费按 0 计' : '未提供待补齐'}
                style={{width: CONTROLS.fieldMd}}
              />
            </Form.Item>
          </Flex>
        );
      })}
      <Form.Item
        name="thinking_output_price"
        label="思考模式输出价（可选）"
        extra="模式价：本轮输出了思考过程时全部输出 token 按该价计；未配置按普通输出价计">
        <InputNumber min={0} step={0.01} placeholder="未配置" style={{width: CONTROLS.fieldMd}} />
      </Form.Item>

      <Typography.Text strong>阶梯原价（可选，按单次请求输入长度分档）</Typography.Text>
      <Form.List name="tiers">
        {(fields, {add, remove}) => (
          <Flex vertical gap={12}>
            {fields.map(field => (
              <Flex key={field.key} gap={12} wrap align="flex-end">
                <Form.Item name={[field.name, 'up_to_input_tokens']} label="输入长度上限">
                  <InputNumber min={1} step={1} style={{width: CONTROLS.fieldSm}} />
                </Form.Item>
                <Form.Item name={[field.name, 'input_uncached_price']} label="阶梯输入原价">
                  <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                </Form.Item>
                <Form.Item name={[field.name, 'cache_read_price']} label="阶梯缓存命中">
                  <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                </Form.Item>
                <Form.Item name={[field.name, 'cache_write_price']} label="阶梯缓存写入">
                  <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                </Form.Item>
                <Form.Item name={[field.name, 'output_price']} label="阶梯输出">
                  <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                </Form.Item>
                <Button type="link" danger htmlType="button" onClick={() => remove(field.name)}>
                  删除阶梯价
                </Button>
              </Flex>
            ))}
            <Button
              type="link"
              htmlType="button"
              style={{width: 'fit-content', padding: 0}}
              onClick={() => add({
                up_to_input_tokens: 1000,
                input_uncached_price: null,
                cache_read_price: null,
                cache_write_price: null,
                output_price: null,
              })}>
              新增阶梯价
            </Button>
          </Flex>
        )}
      </Form.List>

      <Typography.Text strong>忙闲时段价（可选，按北京时间 UTC+8 匹配；法定节假日按空闲未实现）</Typography.Text>
      <Form.List name="time_bands">
        {(fields, {add, remove}) => (
          <Flex vertical gap={16}>
            {fields.map(field => (
              <Flex key={field.key} vertical gap={12} style={{padding: 'var(--ant-padding-sm)', border: '1px solid var(--ant-color-border-secondary)', borderRadius: 'var(--ant-border-radius)'}}>
                <Flex gap={12} wrap align="flex-end">
                  <Form.Item name={[field.name, 'band_name']} label="时段名称">
                    <Input placeholder="idle" style={{width: CONTROLS.inputMd}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'band_start']} label="起始时刻">
                    <Input placeholder="23:00" style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'band_end']} label="结束时刻">
                    <Input placeholder="06:00" style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'weekdays']} label="生效星期">
                    <Select
                      mode="multiple"
                      maxTagCount="responsive"
                      placeholder="留空表示每日"
                      style={{minWidth: CONTROLS.fieldMd}}
                      options={[1, 2, 3, 4, 5, 6, 7].map(day => ({value: day, label: WEEKDAY_LABELS[day]}))}
                    />
                  </Form.Item>
                </Flex>
                <Flex gap={12} wrap align="flex-end">
                  <Form.Item name={[field.name, 'input_uncached_price']} label="时段输入原价">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'cache_read_price']} label="时段缓存命中">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'cache_write_price']} label="时段缓存写入">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'output_price']} label="时段输出">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldSm}} />
                  </Form.Item>
                  <Button type="link" danger htmlType="button" onClick={() => remove(field.name)}>
                    删除忙闲时段
                  </Button>
                </Flex>
              </Flex>
            ))}
            <Button
              type="link"
              htmlType="button"
              style={{width: 'fit-content', padding: 0}}
              onClick={() => add({
                band_name: '',
                band_start: '',
                band_end: '',
                weekdays: [],
                input_uncached_price: null,
                cache_read_price: null,
                cache_write_price: null,
                output_price: null,
              })}>
              新增忙闲时段
            </Button>
          </Flex>
        )}
      </Form.List>
      <Typography.Text type="secondary">模型标识：{model.model_id}</Typography.Text>
    </Flex>
  );
}

export function PlatformPriceForm({model}: {model: AdminModel}) {
  const form = Form.useFormInstance();
  const effectiveMode = Form.useWatch('price_effective_mode', form) as EffectiveMode | undefined;
  const watched = Form.useWatch([], form) as (ProviderPriceValues & PlatformPriceValues) | undefined;
  const preview = watched ? derivePlatformPreview({
    ...providerPriceInitialValues(model),
    ...platformPriceInitialValues(model),
    ...watched,
  }) : null;
  return (
    <Flex vertical gap={16}>
      <Typography.Text type="secondary">
        平台价由服务端按「原价 ÷ 1000 × 兑换比例 × 系数」推导，无手工录入入口；模型系数必填，无缺省值、无全局默认。
      </Typography.Text>
      <Flex gap={16} wrap>
        <Form.Item name="coefficient" label="模型系数">
          <InputNumber min={0} step={0.1} placeholder="必填" style={{width: CONTROLS.fieldMd}} />
        </Form.Item>
        <Form.Item name="exchange_ratio" label="兑换比例（显式输入占位）">
          <InputNumber min={0} step={0.01} placeholder="必填，不设默认值" style={{width: CONTROLS.fieldMd}} />
        </Form.Item>
        <Form.Item name="min_charge_credits" label="最低计费">
          <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldMd}} />
        </Form.Item>
      </Flex>
      <Form.Item name="price_effective_mode" label="生效方式">
        <Radio.Group
          options={[
            {value: 'immediate', label: '立即生效'},
            {value: 'scheduled', label: '指定时间'},
          ]}
        />
      </Form.Item>
      {effectiveMode === 'scheduled' && (
        <Form.Item
          name="price_effective_at"
          label="平台价生效时间"
          preserve={false}>
          <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
        </Form.Item>
      )}
      <Typography.Title level={5} style={{marginBottom: 0}}>
        平台价
      </Typography.Title>
      {model.state === 'missing_coefficient' && (
        <Alert type="warning" showIcon title="模型系数未填：模型不可用，请填写系数并发布平台价" />
      )}
      {model.state === 'price_incomplete' && (
        <Alert type="warning" showIcon title="价格维度未补齐：模型不可用，请补齐原价或显式声明不收费" />
      )}
      <Flex gap={24} wrap>
        {[
          ['输入（缓存未命中）', preview?.input_uncached],
          ['缓存命中', preview?.cache_read],
          ['缓存写入', preview?.cache_write],
          ['输出', preview?.output],
        ].map(([label, value]) => (
          <Flex key={String(label)} vertical gap={4}>
            <Typography.Text type="secondary">{`${label}（积分/千 token）`}</Typography.Text>
            <Typography.Text strong>
              {value === null || value === undefined ? '待补齐' : String(value)}
            </Typography.Text>
          </Flex>
        ))}
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">思考模式输出（积分/千 token）</Typography.Text>
          <Typography.Text strong>
            {preview?.thinking_output === null || preview?.thinking_output === undefined
              ? '—'
              : String(preview.thinking_output)}
          </Typography.Text>
        </Flex>
      </Flex>
      {model.rate_version != null && (
        <Space>
          <Typography.Text type="secondary">
            {`当前生效版本 v${model.rate_version}；平台价仅影响后续调用，历史账单不变`}
          </Typography.Text>
        </Space>
      )}
      {model.upcoming_effective_from && (
        <Alert
          type="warning"
          showIcon
          title={`新平台价将于 ${formatInstant(model.upcoming_effective_from)} 生效`}
        />
      )}
    </Flex>
  );
}

function formatInstant(value: string): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}
