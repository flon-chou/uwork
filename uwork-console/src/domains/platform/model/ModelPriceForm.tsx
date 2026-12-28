import {CONTROLS} from '@/theme/controls';
import {
  Alert,
  Button,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Row,
  Select,
  theme,
  Typography,
} from 'antd';
import {useEffect, useState} from 'react';
import type {
  AdminModel,
  BillingProfile,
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
  input_uncached_price: number | null;
  cache_read_price: number | null;
  cache_write_price: number | null;
  output_price: number | null;
  thinking_output_price: number | null;
  tiers: PriceTierView[];
  time_bands: PriceTimeBandView[];
}

export interface PlatformPriceValues {
  coefficient: number | null;
  min_charge_credits: number;
  price_effective_mode: EffectiveMode;
  price_effective_at: string;
}

const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

export function modelBillingProfile(model: AdminModel): BillingProfile {
  return model.billing_profile ?? model.provider_price?.billing_profile ?? 'unknown';
}

export function isInputOnlyBillingProfile(profile: BillingProfile | undefined): boolean {
  return profile === 'embedding_input' || profile === 'rerank_input' || profile === 'decision_input';
}

/** 原价版本值 → 表单数字：missing/not_applicable 留空（null），declared_free 显示 0（不收费），priced 显示原价（含 0）。 */
function formPrice(state: PriceDimensionState, price: number | null): number | null {
  if (state === 'missing' || state === 'not_applicable') return null;
  if (state === 'declared_free') return 0;
  return price;
}

export function providerPriceInitialValues(model: AdminModel): ProviderPriceValues {
  const provider = model.provider_price;
  const inputOnly = isInputOnlyBillingProfile(modelBillingProfile(model));
  return {
    currency: provider?.currency ?? '',
    price_unit: provider?.price_unit ?? '',
    input_uncached_price: provider ? formPrice(provider.input_uncached_state, provider.input_uncached_price) : null,
    cache_read_price: inputOnly ? null : (provider ? formPrice(provider.cache_read_state, provider.cache_read_price) : null),
    cache_write_price: inputOnly ? null : (provider ? formPrice(provider.cache_write_state, provider.cache_write_price) : null),
    output_price: inputOnly ? null : (provider ? formPrice(provider.output_state, provider.output_price) : null),
    thinking_output_price: inputOnly ? null : (provider?.thinking_output_price ?? null),
    tiers: inputOnly ? [] : (provider?.tiers ?? []),
    time_bands: inputOnly ? [] : (provider?.time_bands ?? []),
  };
}

export function platformPriceInitialValues(model: AdminModel): PlatformPriceValues {
  return {
    coefficient: model.coefficient,
    min_charge_credits: model.min_charge_credits ?? 0,
    price_effective_mode: 'immediate',
    price_effective_at: '',
  };
}

function canonicalProvider(values: ProviderPriceValues, inputOnly: boolean): ProviderPriceValues {
  return {
    currency: (values.currency ?? '').trim().toUpperCase(),
    price_unit: (values.price_unit ?? '').trim(),
    input_uncached_price: values.input_uncached_price ?? null,
    cache_read_price: inputOnly ? null : (values.cache_read_price ?? null),
    cache_write_price: inputOnly ? null : (values.cache_write_price ?? null),
    output_price: inputOnly ? null : (values.output_price ?? null),
    thinking_output_price: inputOnly ? null : (values.thinking_output_price ?? null),
    tiers: inputOnly ? [] : (values.tiers ?? []),
    time_bands: inputOnly ? [] : (values.time_bands ?? []),
  };
}

export function hasProviderPriceChanges(model: AdminModel, values: ProviderPriceValues): boolean {
  const inputOnly = isInputOnlyBillingProfile(modelBillingProfile(model));
  return JSON.stringify(canonicalProvider(values, inputOnly))
    !== JSON.stringify(canonicalProvider(providerPriceInitialValues(model), inputOnly));
}

export function hasPlatformPriceChanges(model: AdminModel, values: PlatformPriceValues): boolean {
  return (
    values.coefficient !== (model.coefficient ?? null)
    || values.min_charge_credits !== (model.min_charge_credits ?? 0)
    || values.price_effective_mode !== 'immediate'
    || values.price_effective_at !== ''
  );
}

export function validateProviderPriceValues(values: ProviderPriceValues, inputOnly = false): string | null {
  const currencyValid = /^[A-Z]{3}$/.test((values.currency ?? '').trim().toUpperCase());
  const unitValid = Boolean((values.price_unit ?? '').trim());
  if (!currencyValid || !unitValid) {
    return '原价币种与单位随上游同步，请先重新同步上游价目';
  }
  const inputValue = values.input_uncached_price ?? null;
  if (inputValue !== null && (!Number.isFinite(inputValue) || inputValue < 0)) {
    return '输入原价不能为负';
  }
  if (inputOnly) {
    return null;
  }
  const dimensions: Array<{label: string; value: number | null}> = [
    {label: '输入（缓存未命中）', value: values.input_uncached_price ?? null},
    {label: '缓存命中', value: values.cache_read_price ?? null},
    {label: '缓存写入', value: values.cache_write_price ?? null},
    {label: '输出', value: values.output_price ?? null},
  ];
  for (const dimension of dimensions) {
    if (dimension.value !== null
      && (!Number.isFinite(dimension.value) || dimension.value < 0)) {
      return `${dimension.label}原价不能为负`;
    }
  }
  if (values.thinking_output_price !== null
    && values.thinking_output_price !== undefined
    && (!Number.isFinite(values.thinking_output_price) || values.thinking_output_price < 0)) {
    return '思考模式输出价不能为负';
  }
  for (const tier of values.tiers ?? []) {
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
  for (const band of values.time_bands ?? []) {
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

export function validatePlatformPriceValues(
  values: PlatformPriceValues,
  platformRatio: number | null,
): string | null {
  if (values.coefficient === null || values.coefficient === undefined || values.coefficient <= 0) {
    return '模型系数必填且为正数（无缺省值、无全局默认）';
  }
  if (platformRatio === null || platformRatio === undefined || platformRatio <= 0) {
    return '平台兑换比例未设置，请先在系统设置「计费设置」维护后再发布平台价';
  }
  if (values.min_charge_credits < 0) {
    return '最低计费不能为负';
  }
  if (values.price_effective_mode === 'scheduled' && !values.price_effective_at) {
    return '请选择指定生效时间';
  }
  return null;
}

/**
 * 表单价格 → 接口维度三态：留空＝missing（未提供待补齐）；0＝declared_free（运营显式声明不收费，按 0 计）；
 * 仅当原值本就是上游 priced 0（真免费）时保持 priced 0；正数＝priced。
 */
function dimensionInput(
  value: number | null | undefined,
  original?: {state: PriceDimensionState; price: number | null},
): {state: PriceDimensionState; price: number | null} {
  if (value === null || value === undefined) {
    return {state: 'missing', price: null};
  }
  if (value === 0) {
    if (original?.state === 'priced' && original.price === 0) {
      return {state: 'priced', price: 0};
    }
    return {state: 'declared_free', price: null};
  }
  return {state: 'priced', price: value};
}

export function buildProviderPriceInput(model: AdminModel, values: ProviderPriceValues): ProviderPricePublishInput {
  const provider = model.provider_price;
  const profile = modelBillingProfile(model);
  const inputOnly = isInputOnlyBillingProfile(profile);
  const inputDim = dimensionInput(values.input_uncached_price,
    provider ? {state: provider.input_uncached_state, price: provider.input_uncached_price} : undefined);
  if (inputOnly) {
    return {
      model_id: model.model_id,
      currency: (values.currency ?? '').trim().toUpperCase(),
      price_unit: (values.price_unit ?? '').trim(),
      input_uncached_state: inputDim.state,
      input_uncached_price: inputDim.price,
      cache_read_state: 'not_applicable',
      cache_read_price: null,
      cache_write_state: 'not_applicable',
      cache_write_price: null,
      output_state: 'not_applicable',
      output_price: null,
      thinking_output_price: null,
      tiers: [],
      time_bands: [],
    };
  }
  const cacheReadDim = dimensionInput(values.cache_read_price,
    provider ? {state: provider.cache_read_state, price: provider.cache_read_price} : undefined);
  const cacheWriteDim = dimensionInput(values.cache_write_price,
    provider ? {state: provider.cache_write_state, price: provider.cache_write_price} : undefined);
  const outputDim = dimensionInput(values.output_price,
    provider ? {state: provider.output_state, price: provider.output_price} : undefined);
  return {
    model_id: model.model_id,
    currency: (values.currency ?? '').trim().toUpperCase(),
    price_unit: (values.price_unit ?? '').trim(),
    input_uncached_state: inputDim.state,
    input_uncached_price: inputDim.price,
    cache_read_state: cacheReadDim.state,
    cache_read_price: cacheReadDim.price,
    cache_write_state: cacheWriteDim.state,
    cache_write_price: cacheWriteDim.price,
    output_state: outputDim.state,
    output_price: outputDim.price,
    thinking_output_price: values.thinking_output_price ?? null,
    tiers: values.tiers ?? [],
    time_bands: values.time_bands ?? [],
  };
}

export function buildModelPriceInput(model: AdminModel, values: PlatformPriceValues): ModelPricePublishInput {
  return {
    model_id: model.model_id,
    coefficient: values.coefficient as number,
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

/** 平台价推导预览：原价 × 当前平台兑换比例 × 系数（积分/百万 token）；留空保持空，0 表示不收费按 0 计。 */
export function derivePlatformPreview(
  values: ProviderPriceValues & PlatformPriceValues,
  platformRatio: number | null,
  inputOnly = false,
): PlatformPricePreview | null {
  const factor = (Number(platformRatio) || 0) * (Number(values.coefficient) || 0);
  if (!Number.isFinite(factor) || factor <= 0) {
    return null;
  }
  const convert = (price: number | null): number | null => {
    if (price === null || price === undefined) {
      return null;
    }
    if (price === 0) {
      return 0;
    }
    if (!Number.isFinite(price)) {
      return null;
    }
    return Number((price * factor).toFixed(6));
  };
  if (inputOnly) {
    return {
      input_uncached: convert(values.input_uncached_price ?? null),
      cache_read: null,
      cache_write: null,
      output: null,
      thinking_output: null,
    };
  }
  const output = values.output_price ?? null;
  let thinking: number | null = null;
  if (values.thinking_output_price !== null && values.thinking_output_price !== undefined && output !== null) {
    thinking = output === 0
      ? 0
      : Number(((values.thinking_output_price ?? 0) * factor).toFixed(6));
  }
  return {
    input_uncached: convert(values.input_uncached_price ?? null),
    cache_read: convert(values.cache_read_price ?? null),
    cache_write: convert(values.cache_write_price ?? null),
    output: convert(output),
    thinking_output: thinking,
  };
}

export default function ProviderPriceForm({model}: {model: AdminModel}) {
  const form = Form.useFormInstance();
  const {token} = theme.useToken();
  const profile = modelBillingProfile(model);
  const inputOnly = isInputOnlyBillingProfile(profile);
  const providerProfile = model.provider_price?.billing_profile;
  const providerProfileMismatch =
    model.state === 'price_profile_mismatch'
    && providerProfile !== undefined && providerProfile !== 'unknown' && profile !== 'unknown'
    && providerProfile !== profile;
  const inputUncached = Form.useWatch('input_uncached_price', form);
  const cacheRead = Form.useWatch('cache_read_price', form);
  const cacheWrite = Form.useWatch('cache_write_price', form);
  const output = Form.useWatch('output_price', form);
  if (profile === 'unknown') {
    return (
      <Alert
        type="warning"
        showIcon
        title="模型用途未确定（未登记且无运营覆盖）：不可编辑价格"
        description="请先在上方「模型用途」选择用途并保存；保存后按新计价形态显示原价表单，尚未同步原价时再到模型渠道页执行「重新同步」。"
      />
    );
  }
  const missingProviderPrice = !model.provider_price;
  if (inputOnly) {
    const inputMissing = inputUncached === null || inputUncached === undefined;
    return (
      <Flex vertical gap={12}>
        <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
          当前计价形态仅实时输入适用：留空表示未提供（告警，模型不可用），填 0 表示不收费；缓存读/缓存写/输出为不适用。
        </Typography.Text>
        {missingProviderPrice && (
          <Alert
            type="warning"
            showIcon
            title="尚无供应商原价版本：请先在模型渠道页执行「重新同步」拉取上游价目，再回来补齐原价与平台价"
          />
        )}
        {providerProfileMismatch && (
          <Alert
            type="warning"
            showIcon
            title="供应商原价计价形态与当前模型描述不一致：点击「保存」重新发布供应商原价"
          />
        )}
        <Alert
          type="info"
          showIcon
          title="Batch 未接入"
          description="Batch 价目仅保留原始快照，不进入当前平台价，不可编辑。"
        />
        {inputMissing && (
          <Alert
            type="warning"
            showIcon
            title="实时输入原价未提供：模型不可用，请补齐输入原价或填 0 表示不收费"
          />
        )}
        <Row gutter={[16, 12]}>
          <Col xs={24} sm={12} md={6}>
            <Form.Item name="input_uncached_price" label="输入（实时，每百万 tokens）">
              <InputNumber min={0} step={0.01} placeholder="未提供" style={{width: '100%'}} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12} md={6}>
            <Form.Item label="缓存命中（缓存读）">
              <Typography.Text type="secondary">不适用</Typography.Text>
            </Form.Item>
          </Col>
          <Col xs={24} sm={12} md={6}>
            <Form.Item label="缓存写入">
              <Typography.Text type="secondary">不适用</Typography.Text>
            </Form.Item>
          </Col>
          <Col xs={24} sm={12} md={6}>
            <Form.Item label="输出">
              <Typography.Text type="secondary">不适用</Typography.Text>
            </Form.Item>
          </Col>
        </Row>
      </Flex>
    );
  }
  const prices = [inputUncached, cacheRead, cacheWrite, output];
  const hasMissing = prices.some(value => value === null || value === undefined);
  return (
    <Flex vertical gap={12}>
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        留空表示未提供（告警，模型不可用），填 0 表示不收费。
      </Typography.Text>
      {missingProviderPrice && (
        <Alert
          type="warning"
          showIcon
          title="尚无供应商原价版本：请先在模型渠道页执行「重新同步」拉取上游价目，再回来补齐原价与平台价"
        />
      )}
      {providerProfileMismatch && (
        <Alert
          type="warning"
          showIcon
          title="供应商原价计价形态与当前模型描述不一致：点击「保存」重新发布供应商原价"
        />
      )}
      {hasMissing && (
        <Alert
          type="warning"
          showIcon
          title="存在未提供原价维度：模型不可用，请补齐原价或填 0 表示不收费"
        />
      )}
      <Row gutter={[16, 12]}>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="input_uncached_price" label="输入（缓存未命中）">
            <InputNumber min={0} step={0.01} placeholder="未提供" style={{width: '100%'}} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="cache_read_price" label="缓存命中（缓存读）">
            <InputNumber min={0} step={0.01} placeholder="未提供" style={{width: '100%'}} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="cache_write_price" label="缓存写入">
            <InputNumber min={0} step={0.01} placeholder="未提供" style={{width: '100%'}} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="output_price" label="输出">
            <InputNumber min={0} step={0.01} placeholder="未提供" style={{width: '100%'}} />
          </Form.Item>
        </Col>
      </Row>
      <Form.Item
        name="thinking_output_price"
        label="思考模式输出价（可选）"
        extra="本轮输出了思考过程时全部输出 token 按该价计；未配置按普通输出价计">
        <InputNumber min={0} step={0.01} placeholder="未配置" style={{width: CONTROLS.fieldMd}} />
      </Form.Item>
      <AdvancedPriceOptions />
    </Flex>
  );
}

function AdvancedPriceOptions() {
  const form = Form.useFormInstance();
  const tiers = Form.useWatch('tiers', form) as PriceTierView[] | undefined;
  const timeBands = Form.useWatch('time_bands', form) as PriceTimeBandView[] | undefined;
  const hasRules = (tiers?.length ?? 0) > 0 || (timeBands?.length ?? 0) > 0;
  const [open, setOpen] = useState(hasRules);
  useEffect(() => {
    if (hasRules) setOpen(true);
  }, [hasRules]);
  return (
    <Flex vertical gap={12}>
      <Button
        type="link"
        htmlType="button"
        style={{padding: 0, width: 'fit-content'}}
        aria-expanded={open}
        onClick={() => setOpen(previous => !previous)}>
        {open ? '收起高级价格选项' : `展开高级价格选项${hasRules ? '（已有阶梯或忙闲时段规则）' : '（阶梯价 / 忙闲时段）'}`}
      </Button>
      <Flex vertical gap={16} style={{display: open ? undefined : 'none'}}>
        <Typography.Text strong>阶梯原价（可选，按单次请求输入长度分档）</Typography.Text>
        <Form.List name="tiers">
          {(fields, {add, remove}) => (
            <Flex vertical gap={12}>
              {fields.map(field => (
                <Flex key={field.key} gap={12} wrap align="flex-end">
                  <Form.Item name={[field.name, 'up_to_input_tokens']} label="输入长度上限">
                    <InputNumber min={1} step={1} style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'input_uncached_price']} label="阶梯输入原价">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'cache_read_price']} label="阶梯缓存命中">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'cache_write_price']} label="阶梯缓存写入">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'output_price']} label="阶梯输出">
                    <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                  </Form.Item>
                  <Button type="link" danger htmlType="button" onClick={() => remove(field.name)}>
                    删除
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
                      <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'cache_read_price']} label="时段缓存命中">
                      <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'cache_write_price']} label="时段缓存写入">
                      <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
                    </Form.Item>
                    <Form.Item name={[field.name, 'output_price']} label="时段输出">
                      <InputNumber min={0} step={0.01} style={{width: CONTROLS.inputSm}} />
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
      </Flex>
    </Flex>
  );
}

export function PlatformPriceForm({
  model,
  platformRatio,
  ratioPending = false,
}: {
  model: AdminModel;
  platformRatio: number | null;
  ratioPending?: boolean;
}) {
  const form = Form.useFormInstance();
  const {token} = theme.useToken();
  const effectiveMode = Form.useWatch('price_effective_mode', form) as EffectiveMode | undefined;
  const watched = Form.useWatch([], form) as (ProviderPriceValues & PlatformPriceValues) | undefined;
  const inputOnly = isInputOnlyBillingProfile(modelBillingProfile(model));
  const preview = watched ? derivePlatformPreview({
    ...providerPriceInitialValues(model),
    ...platformPriceInitialValues(model),
    ...watched,
  }, platformRatio, inputOnly) : null;
  const frozenRatio = model.exchange_ratio;
  const ratioMismatch =
    frozenRatio !== null && platformRatio !== null && frozenRatio !== platformRatio;
  const displayedRatio = ratioMismatch ? frozenRatio : platformRatio;
  return (
    <Flex vertical gap={12}>
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        平台价由服务端按「原价 × 兑换比例 × 系数」推导（积分/百万 token）；兑换比例取自系统设置「计费设置」当前比例，
        发布时冻结进价格版本；模型系数必填，无缺省值、无全局默认。
      </Typography.Text>
      {!ratioPending && platformRatio === null && (
        <Alert
          type="warning"
          showIcon
          title="平台兑换比例未设置：请先到系统设置「计费设置」维护后再发布平台价"
        />
      )}
      {ratioMismatch && (
        <Alert
          type="warning"
          showIcon
          title={`平台兑换比例已调整为 ${formatRatio(platformRatio)}，当前生效版本冻结比例为 ${formatRatio(frozenRatio)}；该模型存在待生效版本未参与重估，重新发布后按新比例生效`}
        />
      )}
      <Row gutter={[16, 12]}>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="coefficient" label="模型系数">
            <InputNumber min={0} step={0.1} placeholder="必填" style={{width: '100%'}} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Flex vertical gap={4}>
            <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
              兑换比例（平台级）
            </Typography.Text>
            <Typography.Text strong aria-label="平台兑换比例">
              {ratioPending
                ? '读取中…'
                : displayedRatio === null ? '未设置' : formatRatio(displayedRatio)}
            </Typography.Text>
            {ratioMismatch && (
              <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                展示当前生效版本冻结值
              </Typography.Text>
            )}
          </Flex>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="min_charge_credits" label="最低计费">
            <InputNumber min={0} step={0.01} style={{width: '100%'}} />
          </Form.Item>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Form.Item name="price_effective_mode" label="生效方式">
            <Radio.Group
              options={[
                {value: 'immediate', label: '立即生效'},
                {value: 'scheduled', label: '指定时间'},
              ]}
            />
          </Form.Item>
        </Col>
      </Row>
      {effectiveMode === 'scheduled' && (
        <Form.Item
          name="price_effective_at"
          label="平台价生效时间"
          preserve={false}>
          <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
        </Form.Item>
      )}
      <Flex vertical gap={8}>
        <Flex justify="space-between" align="baseline" gap={12} wrap>
          <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
            平台价预览（积分/百万 token）
          </Typography.Text>
          <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
            {`当前生效版本${model.rate_version != null ? ` v${model.rate_version}` : '未发布'}`}
          </Typography.Text>
        </Flex>
        {model.state === 'model_unknown' && (
          <Alert
            type="warning"
            showIcon
            title="模型用途未确定：请先设置并保存模型用途，再配置系数与平台价"
          />
        )}
        {model.state === 'missing_coefficient' && (
          <Alert type="warning" showIcon title="模型系数未填：模型不可用，请填写系数并发布平台价" />
        )}
        {model.state === 'price_profile_mismatch' && (
          <Alert
            type="warning"
            showIcon
            title="当前生效价格版本的计价形态与模型描述不一致（历史版本）：点击「保存」按当前描述重新发布平台价"
          />
        )}
        {model.state === 'price_incomplete' && (
          <Alert
            type="warning"
            showIcon
            title={inputOnly
              ? '适用输入维度未补齐：模型不可用，请补齐实时输入原价或填 0 表示不收费'
              : '价格维度未补齐：模型不可用，请补齐原价或填 0 表示不收费'}
          />
        )}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
          border: `1px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadius,
          overflow: 'hidden',
        }}>
          {([
            [inputOnly ? '输入（实时）' : '输入（缓存未命中）', platformValue(preview?.input_uncached)],
            ['缓存命中', inputOnly ? '不适用' : platformValue(preview?.cache_read)],
            ['缓存写入', inputOnly ? '不适用' : platformValue(preview?.cache_write)],
            ['输出', inputOnly ? '不适用' : platformValue(preview?.output)],
            ['思考模式输出', inputOnly ? '不适用' : platformValue(preview?.thinking_output, '—')],
          ] as Array<[string, string]>).map(([label, value], index) => (
            <div key={label} style={{
              padding: '8px 12px',
              borderLeft: index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
            }}>
              <Typography.Text
                type="secondary"
                title={label}
                style={{display: 'block', fontSize: token.fontSizeSM, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'}}>
                {label}
              </Typography.Text>
              <Typography.Text strong style={{display: 'block', marginTop: 'var(--ant-margin-xxs)', fontVariantNumeric: 'tabular-nums'}}>
                {value}
              </Typography.Text>
            </div>
          ))}
        </div>
        {model.upcoming_effective_from && (
          <Alert
            type="warning"
            showIcon
            title={`新平台价将于 ${formatInstant(model.upcoming_effective_from)} 生效`}
          />
        )}
      </Flex>
    </Flex>
  );
}

function formatRatio(ratio: number): string {
  return `1 元 = ${Number.isInteger(ratio) ? ratio : Number(ratio.toFixed(8))} 积分`;
}

function platformValue(value: number | null | undefined, fallback = '待补齐'): string {
  return value === null || value === undefined ? fallback : String(value);
}

function formatInstant(value: string): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}
