import {CONTROLS} from '@/theme/controls';
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Form,
  Input,
  InputNumber,
  Radio,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import {useId, useState} from 'react';
import type {AdminModel, ModelPricePublishInput, TimeBand, TimeBandPublishInput} from '@/api/model';
import DataTable from '@/components/DataTable';
import StatusTag from '@/components/StatusTag';
import {referencePriceDisplay} from './pricingMath';

type EffectiveMode = 'immediate' | 'scheduled';
type BandMode = 'multiplier' | 'absolute';

export interface UserPriceValues {
  input_credits_per_ktok: number;
  output_credits_per_ktok: number;
  cache_read_credits_per_ktok: number;
  cache_write_credits_per_ktok: number;
  price_effective_mode: EffectiveMode;
  price_effective_at: string;
}

export interface AdvancedPriceValues {
  min_charge_credits: number;
  band_start: string;
  band_end: string;
  band_weekdays: number[];
  band_pricing_mode: BandMode;
  band_multiplier: number;
  band_input_credits_per_ktok: number;
  band_output_credits_per_ktok: number;
  band_cache_read_credits_per_ktok: number;
  band_cache_write_credits_per_ktok: number;
  band_effective_mode: EffectiveMode;
  band_effective_at: string;
}

const USER_PRICE_FIELDS = [
  {name: 'input_credits_per_ktok', label: '输入价格（积分/千 token）'},
  {name: 'output_credits_per_ktok', label: '输出价格（积分/千 token）'},
  {name: 'cache_read_credits_per_ktok', label: '缓存读取价格（积分/千 token）'},
  {name: 'cache_write_credits_per_ktok', label: '缓存写入价格（积分/千 token）'},
] as const;

const WEEKDAY_LABELS: Record<number, string> = {
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
  7: '周日',
};

const ABSOLUTE_BAND_FIELDS = [
  {name: 'band_input_credits_per_ktok', label: '分时输入价（积分/千 token）'},
  {name: 'band_output_credits_per_ktok', label: '分时输出价（积分/千 token）'},
  {name: 'band_cache_read_credits_per_ktok', label: '分时缓存读取价（积分/千 token）'},
  {name: 'band_cache_write_credits_per_ktok', label: '分时缓存写入价（积分/千 token）'},
] as const;

const BAND_DRAFT_FIELDS = [
  'band_start',
  'band_end',
  'band_weekdays',
  'band_pricing_mode',
  'band_multiplier',
  'band_input_credits_per_ktok',
  'band_output_credits_per_ktok',
  'band_cache_read_credits_per_ktok',
  'band_cache_write_credits_per_ktok',
  'band_effective_mode',
  'band_effective_at',
] as const;

export function userPriceInitialValues(model: AdminModel): UserPriceValues {
  return {
    input_credits_per_ktok: model.input_credits_per_ktok ?? 0,
    output_credits_per_ktok: model.output_credits_per_ktok ?? 0,
    cache_read_credits_per_ktok: model.cache_read_credits_per_ktok ?? 0,
    cache_write_credits_per_ktok: model.cache_write_credits_per_ktok ?? 0,
    price_effective_mode: 'immediate',
    price_effective_at: '',
  };
}

export function advancedPriceInitialValues(model: AdminModel): AdvancedPriceValues {
  return {
    min_charge_credits: model.min_charge_credits ?? 0,
    band_start: '',
    band_end: '',
    band_weekdays: [],
    band_pricing_mode: 'multiplier',
    band_multiplier: 0.8,
    band_input_credits_per_ktok: 0,
    band_output_credits_per_ktok: 0,
    band_cache_read_credits_per_ktok: 0,
    band_cache_write_credits_per_ktok: 0,
    band_effective_mode: 'immediate',
    band_effective_at: '',
  };
}

export function hasUserPriceChanges(model: AdminModel, values: UserPriceValues): boolean {
  return (
    values.input_credits_per_ktok !== (model.input_credits_per_ktok ?? 0) ||
    values.output_credits_per_ktok !== (model.output_credits_per_ktok ?? 0) ||
    values.cache_read_credits_per_ktok !== (model.cache_read_credits_per_ktok ?? 0) ||
    values.cache_write_credits_per_ktok !== (model.cache_write_credits_per_ktok ?? 0) ||
    values.price_effective_mode !== 'immediate' ||
    values.price_effective_at !== ''
  );
}

export function hasMinimumChargeChange(model: AdminModel, values: AdvancedPriceValues): boolean {
  return values.min_charge_credits !== (model.min_charge_credits ?? 0);
}

export function hasTimeBandDraft(values: AdvancedPriceValues): boolean {
  return Boolean(values.band_start || values.band_end);
}

export function buildModelPriceInput(
  model: AdminModel,
  values: UserPriceValues & {min_charge_credits: number},
): ModelPricePublishInput {
  return {
    model_id: model.model_id,
    provider: model.provider,
    cache_in_prompt_tokens: model.cache_in_prompt_tokens ?? true,
    input_credits_per_ktok: values.input_credits_per_ktok,
    output_credits_per_ktok: values.output_credits_per_ktok,
    cache_read_credits_per_ktok: values.cache_read_credits_per_ktok,
    cache_write_credits_per_ktok: values.cache_write_credits_per_ktok,
    min_charge_credits: values.min_charge_credits,
    effective_from: effectiveFrom(values.price_effective_mode, values.price_effective_at),
  };
}

export function buildTimeBandInput(
  model: AdminModel,
  values: AdvancedPriceValues,
  rateVersion?: number | null,
): TimeBandPublishInput | null {
  if (!hasTimeBandDraft(values)) {
    return null;
  }
  return {
    model_id: model.model_id,
    rate_version: rateVersion ?? undefined,
    band_start: values.band_start,
    band_end: values.band_end,
    weekdays: values.band_weekdays,
    pricing_mode: values.band_pricing_mode,
    ...(values.band_pricing_mode === 'multiplier'
      ? {multiplier: values.band_multiplier}
      : {
          input_credits_per_ktok: values.band_input_credits_per_ktok,
          output_credits_per_ktok: values.band_output_credits_per_ktok,
          cache_read_credits_per_ktok: values.band_cache_read_credits_per_ktok,
          cache_write_credits_per_ktok: values.band_cache_write_credits_per_ktok,
        }),
    effective_from: effectiveFrom(values.band_effective_mode, values.band_effective_at),
  };
}

export function effectiveFrom(mode: EffectiveMode, value: string): string {
  return mode === 'immediate' ? new Date().toISOString() : new Date(value).toISOString();
}

export default function ModelPriceForm({model}: {model: AdminModel}) {
  const effectiveMode = Form.useWatch('price_effective_mode');
  return (
    <Flex vertical gap={16}>
      <Flex gap={16} wrap>
        {USER_PRICE_FIELDS.map(field => (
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
          label="用户价格生效时间"
          preserve={false}
          rules={[{required: true, message: '请选择用户价格生效时间'}]}>
          <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
        </Form.Item>
      )}
      <Descriptions
        size="small"
        column={1}
        items={[
          {
            key: 'reference_price',
            label: '参考结构单价（服务端计算）',
            children: model.reference_price_credits_per_ktok == null
              ? '价格未配置'
              : referencePriceDisplay(model.reference_price_credits_per_ktok),
          },
        ]}
      />
      {model.upcoming_effective_from && (
        <Alert
          type="warning"
          showIcon
          title={
            <Space>
              <StatusTag status="pending" label="待生效" />
              新用户价格将于 {formatInstant(model.upcoming_effective_from)} 生效
            </Space>
          }
        />
      )}
    </Flex>
  );
}

export function ModelAdvancedPriceForm({model}: {model: AdminModel}) {
  const form = Form.useFormInstance();
  const bandMode = Form.useWatch('band_pricing_mode');
  const bandEffectiveMode = Form.useWatch('band_effective_mode');
  const bandDraftId = useId();
  const [bandDraftOpen, setBandDraftOpen] = useState(false);
  const resetBandDraft = () => {
    const minimum = form.getFieldValue('min_charge_credits');
    form.setFieldsValue({...advancedPriceInitialValues(model), min_charge_credits: minimum});
    form.setFields(BAND_DRAFT_FIELDS.map(name => ({name, errors: []})));
  };
  return (
    <Flex vertical gap={16}>
      <Form.Item
        name="min_charge_credits"
        label="最低计费"
        rules={[{required: true, message: '请输入最低计费'}]}>
        <InputNumber min={0} step={0.01} style={{width: CONTROLS.fieldMd}} />
      </Form.Item>
      <Typography.Title level={5} style={{marginBottom: 0}}>
        分时价
      </Typography.Title>
      {model.time_bands.length > 0 && (
        <DataTable<TimeBand>
          rowKey="id"
          size="compact"
          pagination={false}
          sticky={false}
          dataSource={model.time_bands}
          columns={[
            {
              title: '时段',
              key: 'range',
              render: (_, band) => (
                <Space>
                  <span>{`${band.band_start}–${band.band_end}`}</span>
                  {band.band_start > band.band_end && <Tag>跨零点</Tag>}
                </Space>
              ),
            },
            {
              title: '星期',
              key: 'weekdays',
              render: (_, band) =>
                band.weekdays.length === 0
                  ? '每日'
                  : band.weekdays.map(day => WEEKDAY_LABELS[day] ?? String(day)).join('、'),
            },
            {
              title: '计价',
              key: 'pricing',
              render: (_, band) =>
                band.pricing_mode === 'multiplier'
                  ? `折扣系数 ${band.multiplier ?? 1}×`
                  : '四维绝对价',
            },
            {
              title: '生效时间',
              key: 'effective',
              render: (_, band) => formatInstant(band.effective_from ?? ''),
            },
          ]}
        />
      )}
      <Typography.Text strong>新增分时价</Typography.Text>
      {!bandDraftOpen ? (
        <Button
          type="link"
          htmlType="button"
          aria-expanded={false}
          aria-controls={bandDraftId}
          onClick={() => setBandDraftOpen(true)}>
          新增分时价
        </Button>
      ) : (
        <Flex vertical id={bandDraftId} gap={16}>
          <Flex gap={16} wrap>
            <Form.Item
              name="band_start"
              label="起始时刻"
              rules={[{pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '请使用 HH:mm 格式'}]}>
              <Input placeholder="23:30" style={{width: CONTROLS.inputSm}} />
            </Form.Item>
            <Form.Item
              name="band_end"
              label="结束时刻"
              extra="结束时刻早于起始时刻时按跨零点处理"
              rules={[{pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: '请使用 HH:mm 格式'}]}>
              <Input placeholder="00:10" style={{width: CONTROLS.inputSm}} />
            </Form.Item>
            <Form.Item name="band_weekdays" label="生效星期">
              <Select
                mode="multiple"
                maxTagCount="responsive"
                placeholder="留空表示每日"
                style={{minWidth: CONTROLS.fieldMd}}
                options={[1, 2, 3, 4, 5, 6, 7].map(day => ({
                  value: day,
                  label: WEEKDAY_LABELS[day],
                }))}
              />
            </Form.Item>
          </Flex>
          <Form.Item name="band_pricing_mode" label="计价模式">
            <Radio.Group
              options={[
                {value: 'multiplier', label: '折扣系数'},
                {value: 'absolute', label: '四维绝对价'},
              ]}
            />
          </Form.Item>
          {bandMode === 'multiplier' ? (
            <Form.Item
              name="band_multiplier"
              label="折扣系数"
              rules={[{required: true, message: '请输入折扣系数'}]}>
              <InputNumber min={0} step={0.1} style={{width: CONTROLS.fieldSm}} />
            </Form.Item>
          ) : (
            <Flex gap={16} wrap>
              {ABSOLUTE_BAND_FIELDS.map(field => (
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
          )}
          <Form.Item name="band_effective_mode" label="分时价生效方式">
            <Radio.Group
              options={[
                {value: 'immediate', label: '立即生效'},
                {value: 'scheduled', label: '指定时间'},
              ]}
            />
          </Form.Item>
          {bandEffectiveMode === 'scheduled' && (
            <Form.Item
              name="band_effective_at"
              label="分时价生效时间"
              preserve={false}
              rules={[{required: true, message: '请选择分时价生效时间'}]}>
              <Input type="datetime-local" style={{maxWidth: CONTROLS.fieldLg}} />
            </Form.Item>
          )}
          <Space>
            <Button type="link" htmlType="button" onClick={resetBandDraft}>
              清空新增分时价
            </Button>
            <Button
              type="link"
              htmlType="button"
              aria-expanded
              aria-controls={bandDraftId}
              onClick={() => {
                resetBandDraft();
                setBandDraftOpen(false);
              }}>
              收起新增分时价
            </Button>
          </Space>
        </Flex>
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
