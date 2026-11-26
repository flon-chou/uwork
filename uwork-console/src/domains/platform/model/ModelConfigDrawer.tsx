import {
  Alert,
  App,
  Button,
  Collapse,
  Descriptions,
  Flex,
  Form,
  Select,
  Slider,
  Space,
  Switch,
  Typography,
} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {
  publishModelPrice,
  publishProviderPrice,
  publishTimeBand,
  updateModelDefaults,
  type AdminModel,
  type ModelDefaultsRequest,
  type ModelPricePublishInput,
  type ProviderPricePublishInput,
  type TimeBandPublishInput,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import ConfirmChange, {type DiffRow} from '@/components/ConfirmChange';
import DetailDrawer from '@/components/DetailDrawer';
import StatusTag from '@/components/StatusTag';
import ModelPriceForm, {
  ModelAdvancedPriceForm,
  advancedPriceInitialValues,
  buildModelPriceInput,
  buildTimeBandInput,
  hasMinimumChargeChange,
  hasTimeBandDraft,
  hasUserPriceChanges,
  userPriceInitialValues,
  type AdvancedPriceValues,
  type UserPriceValues,
} from './ModelPriceForm';
import ProviderCostForm, {
  buildProviderCostInput,
  hasProviderCostChanges,
  providerCostInitialValues,
  type ProviderCostValues,
} from './ProviderCostForm';

export interface ModelConfigDrawerProps {
  open: boolean;
  model: AdminModel | null;
  onClose: () => void;
  onSaved: () => void;
  onRefresh?: () => void;
}

interface DrawerValues extends UserPriceValues, AdvancedPriceValues, ProviderCostValues {
  is_available: boolean;
  default_level: string;
  default_window_ratio: number;
}

type SaveStep = 'defaults' | 'price' | 'timeBand' | 'providerCost';

const SAVE_STEP_LABELS: Record<SaveStep, string> = {
  defaults: '默认体验',
  price: '用户价格',
  timeBand: '分时价',
  providerCost: '供应商成本价',
};

interface PendingChange {
  title: string;
  defaultsChanged: boolean;
  defaults: ModelDefaultsRequest;
  price: ModelPricePublishInput | null;
  timeBand: TimeBandPublishInput | null;
  providerCost: ProviderPricePublishInput | null;
  diffRows: DiffRow[];
  impact: string[];
}

const STATE_LABELS: Record<AdminModel['state'], string> = {
  disabled: '已下架',
  pending_config: '待配置',
  missing_metadata: '待适配',
  missing_channel: '缺渠道',
  missing_price: '缺价格',
  ready: '可用',
};

export default function ModelConfigDrawer({
  open,
  model,
  onClose,
  onSaved,
  onRefresh,
}: ModelConfigDrawerProps) {
  const {message} = App.useApp();
  const [form] = Form.useForm<DrawerValues>();
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialSuccess, setPartialSuccess] = useState<string[]>([]);
  const completedSteps = useRef(new Set<SaveStep>());
  const publishedRateVersion = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    setPending(null);
    setError(null);
    setPartialSuccess([]);
    completedSteps.current.clear();
    publishedRateVersion.current = null;
  }, [model?.model_id, open]);

  if (!model) {
    return null;
  }

  const submit = async (rawValues: Partial<DrawerValues>) => {
    const values = {...initialValues(model), ...rawValues} as DrawerValues;
    if (Boolean(values.band_start) !== Boolean(values.band_end)) {
      form.setFields([{name: 'band_end', errors: ['请同时填写分时价起始与结束时刻']}]);
      return;
    }
    const defaults: ModelDefaultsRequest = {
      is_available: values.is_available,
      default_level: values.default_level,
      default_window_ratio: values.default_window_ratio / 100,
    };
    const defaultsChanged =
      defaults.is_available !== model.is_available ||
      defaults.default_level !== model.default_level ||
      defaults.default_window_ratio !== model.default_window_ratio;
    const userPriceChanged = hasUserPriceChanges(model, values);
    const minimumChanged = hasMinimumChargeChange(model, values);
    const price = userPriceChanged || minimumChanged ? buildModelPriceInput(model, values) : null;
    const timeBand = buildTimeBandInput(model, values);
    const providerCost = hasProviderCostChanges(model, values)
      ? buildProviderCostInput(model, values)
      : null;
    if (!defaultsChanged && !price && !timeBand && !providerCost) {
      message.info('模型配置未变更');
      return;
    }
    const change = buildChange(model, values, defaultsChanged, defaults, price, timeBand, providerCost);
    completedSteps.current.clear();
    publishedRateVersion.current = null;
    setPartialSuccess([]);
    if (change.impact.length > 0) {
      setPending(change);
      return;
    }
    try {
      await persist(change);
    } catch {
      // 统一错误已写入抽屉摘要，确认弹层之外也需要可见反馈。
    }
  };

  const persist = async (change: PendingChange) => {
    setSaving(true);
    setError(null);
    const runStep = async <T,>(step: SaveStep, action: () => Promise<T>): Promise<T | undefined> => {
      if (completedSteps.current.has(step)) {
        return undefined;
      }
      const result = await action();
      completedSteps.current.add(step);
      return result;
    };
    try {
      if (change.defaultsChanged) {
        await runStep('defaults', () => updateModelDefaults(model.model_id, change.defaults));
      }
      if (change.price) {
        const published = await runStep('price', () => publishModelPrice(change.price!));
        if (published) {
          publishedRateVersion.current = published.rate_version;
        }
      }
      if (change.timeBand) {
        const rateVersion = publishedRateVersion.current ?? change.timeBand.rate_version;
        await runStep('timeBand', () =>
          publishTimeBand({
            ...change.timeBand!,
            ...(rateVersion == null ? {} : {rate_version: rateVersion}),
          }),
        );
      }
      if (change.providerCost) {
        await runStep('providerCost', () => publishProviderPrice(change.providerCost!));
      }
      message.success('模型配置已保存');
      setPartialSuccess([]);
      setPending(null);
      onSaved();
    } catch (cause) {
      const completed = [...completedSteps.current].map(step => SAVE_STEP_LABELS[step]);
      const failure = formatFailure(cause, '模型配置保存失败，请稍后重试');
      setPartialSuccess(completed);
      setError(
        completed.length > 0
          ? `${failure}；重试将跳过已保存步骤。`
          : failure,
      );
      if (completed.length > 0) {
        message.warning(`部分保存成功：${completed.join('、')}`);
        onRefresh?.();
      }
      throw cause;
    } finally {
      setSaving(false);
    }
  };

  const close = () => {
    if (!saving) {
      onClose();
    }
  };

  return (
    <>
      <DetailDrawer
        open={open}
        title={`配置模型 · ${model.label}`}
        width={720}
        onClose={close}
        footer={
          <Space>
            <Button autoInsertSpace={false} disabled={saving} onClick={close}>
              取消
            </Button>
            <Button
              autoInsertSpace={false}
              type="primary"
              htmlType="submit"
              form="model-config-form"
              loading={saving}>
              保存
            </Button>
          </Space>
        }>
        <Form
          key={model.model_id}
          id="model-config-form"
          form={form}
          layout="vertical"
          initialValues={initialValues(model)}
          onFinish={submit}
          disabled={saving}>
          {partialSuccess.length > 0 && (
            <Alert
              type="warning"
              showIcon
              title={`部分保存成功：${partialSuccess.join('、')}。重试将跳过这些步骤。`}
              style={{marginBottom: 16}}
            />
          )}
          {error && (
            <Alert
              type="error"
              showIcon
              closable
              title={error}
              onClose={() => setError(null)}
              style={{marginBottom: 16}}
            />
          )}
          <Flex vertical gap={24}>
            <Flex vertical gap={16}>
              <Typography.Title level={5} style={{marginBottom: 0}}>
                基础配置
              </Typography.Title>
              <Descriptions
                size="small"
                column={1}
                items={[
                  {key: 'state', label: '当前状态', children: <StatusTag status={model.state} label={STATE_LABELS[model.state]} />},
                  {key: 'model', label: '模型标识', children: model.model_id},
                  {key: 'provider', label: '供应商', children: model.provider || '—'},
                  {
                    key: 'context',
                    label: '上下文窗口',
                    children: model.context_size == null ? '未适配' : `${model.context_size.toLocaleString('zh-CN')} tokens`,
                  },
                  {
                    key: 'thinking',
                    label: '思考能力',
                    children: model.supported_levels.length > 0 ? model.supported_levels.join(' / ') : '不支持',
                  },
                ]}
              />
              <Form.Item name="is_available" label="上架状态" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Flex>
            <Flex vertical gap={16}>
              <Typography.Title level={5} style={{marginBottom: 0}}>
                默认体验
              </Typography.Title>
              <Form.Item
                name="default_level"
                label="默认思考档"
                rules={[{required: model.supported_levels.length > 0, message: '请选择默认思考档'}]}>
                <Select
                  disabled={model.supported_levels.length === 0}
                  placeholder={model.supported_levels.length === 0 ? '不支持思考' : '请选择思考档'}
                  options={model.supported_levels.map(level => ({value: level, label: level}))}
                  style={{width: 220}}
                />
              </Form.Item>
              <Typography.Text id="model-default-window-label">默认窗口比例</Typography.Text>
              <Form.Item
                name="default_window_ratio"
                extra="管理端与客户端统一使用模型上限的 30%～90%；非法值拒绝保存。"
                validateFirst
                rules={[
                  {
                    validator: (_, value) => {
                      const ratio = Number(value);
                      return Number.isFinite(ratio) && ratio >= 30 && ratio <= 90
                        ? Promise.resolve()
                        : Promise.reject(new Error('默认窗口比例必须在 30%～90% 之间'));
                    },
                  },
                ]}>
                <Slider
                  ariaLabelForHandle="默认窗口比例"
                  ariaValueTextFormatterForHandle={value => `${value}%`}
                  min={30}
                  max={90}
                  marks={{30: '30%', 60: '60%', 90: '90%'}}
                />
              </Form.Item>
              <Button
                style={{alignSelf: 'flex-start'}}
                disabled={model.system_default_level == null || model.system_default_window_ratio == null}
                onClick={() =>
                  form.setFieldsValue({
                    default_level: model.system_default_level ?? undefined,
                    default_window_ratio: (model.system_default_window_ratio ?? 0) * 100,
                  })
                }>
                恢复系统默认
              </Button>
            </Flex>
            <Flex vertical gap={16}>
              <Typography.Title level={5} style={{marginBottom: 0}}>
                用户价格
              </Typography.Title>
              <ModelPriceForm model={model} />
            </Flex>
            <Collapse
              size="small"
              items={[
                {
                  key: 'advanced',
                  label: '高级价格与财务选项',
                  children: (
                    <Flex vertical gap={24}>
                      <ModelAdvancedPriceForm model={model} />
                      <ProviderCostForm model={model} />
                    </Flex>
                  ),
                },
              ]}
            />
          </Flex>
        </Form>
      </DetailDrawer>
      <ConfirmChange
        open={pending !== null}
        title={pending?.title ?? ''}
        diffRows={pending?.diffRows}
        impact={pending?.impact}
        onConfirm={() => (pending ? persist(pending) : Promise.resolve())}
        onCancel={() => setPending(null)}
      />
    </>
  );
}

function initialValues(model: AdminModel): DrawerValues {
  return {
    is_available: model.is_available,
    default_level: model.default_level,
    default_window_ratio: model.default_window_ratio * 100,
    ...userPriceInitialValues(model),
    ...advancedPriceInitialValues(model),
    ...providerCostInitialValues(model),
  };
}

function buildChange(
  model: AdminModel,
  values: DrawerValues,
  defaultsChanged: boolean,
  defaults: ModelDefaultsRequest,
  price: ModelPricePublishInput | null,
  timeBand: TimeBandPublishInput | null,
  providerCost: ProviderPricePublishInput | null,
): PendingChange {
  const diffRows: DiffRow[] = [];
  const impact: string[] = [];
  const takingDown = defaultsChanged && !defaults.is_available;
  let title = `更新${model.label}配置`;
  if (takingDown) {
    title = `下架${model.label}`;
    diffRows.push({field: '上架状态', before: model.is_available ? '上架' : '下架', after: '下架'});
    impact.push('新调用预检与网关准入将拒绝该模型；已发出的上游请求按现有规则收尾。');
  }
  if (price) {
    title = `发布${model.label}用户价格`;
    diffRows.push(
      {field: '输入/千 token', before: model.input_credits_per_ktok, after: price.input_credits_per_ktok},
      {field: '输出/千 token', before: model.output_credits_per_ktok, after: price.output_credits_per_ktok},
      {field: '缓存读/千 token', before: model.cache_read_credits_per_ktok, after: price.cache_read_credits_per_ktok},
      {field: '缓存写/千 token', before: model.cache_write_credits_per_ktok, after: price.cache_write_credits_per_ktok},
      {field: '最低计费', before: model.min_charge_credits, after: price.min_charge_credits},
      {field: '生效时间', after: formatInstant(price.effective_from)},
    );
    impact.push('到达生效时间后，新轮次按新价结算；历史账单不追溯。');
  }
  if (timeBand) {
    title = `发布${model.label}分时价`;
    diffRows.push({
      field: '分时时段',
      after: `${timeBand.band_start}–${timeBand.band_end}`,
    });
    diffRows.push({
      field: '分时计价',
      after:
        timeBand.pricing_mode === 'multiplier'
          ? `折扣系数 ${timeBand.multiplier}×`
          : '四维绝对价',
    });
    impact.push('分时价按调用发生时刻匹配，跨零点时段分别计价。');
  }
  if (providerCost) {
    title = `发布${model.label}供应商成本价`;
    diffRows.push(
      {field: '成本供应商', after: providerCost.provider},
      {field: '输入成本/百万 token', after: providerCost.input_per_mtok},
      {field: '输出成本/百万 token', after: providerCost.output_per_mtok},
      {field: '缓存读成本/百万 token', after: providerCost.cache_read_per_mtok},
      {field: '缓存写成本/百万 token', after: providerCost.cache_write_per_mtok},
    );
    impact.push('供应商成本价仅用于内部成本与毛利核算，候选渠道缺生效成本价时不可路由。');
  }
  if (defaultsChanged && !price && !timeBand && !providerCost) {
    diffRows.push(
      {field: '默认思考档', before: model.default_level, after: defaults.default_level},
      {field: '默认窗口比例', before: `${model.default_window_ratio * 100}%`, after: `${defaults.default_window_ratio * 100}%`},
    );
  }
  if (takingDown) {
    title = `下架${model.label}`;
  }
  return {title, defaultsChanged, defaults, price, timeBand, providerCost, diffRows, impact};
}

function formatInstant(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}

function formatFailure(cause: unknown, fallback: string): string {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
