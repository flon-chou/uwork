import {
  Alert,
  App,
  Button,
  Collapse,
  Descriptions,
  Flex,
  Form,
  Input,
  Select,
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
import {ApiRequestError, formatApiError} from '@/api/http';
import ConfirmChange, {type DiffRow} from '@/components/ConfirmChange';
import DetailDrawer from '@/components/DetailDrawer';
import ModelIcon from '@/components/ModelIcon';
import {FormGrid} from '@/components/FormGrid';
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
  default_level: string | null;
  display_name: string;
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
  missing_channel: '缺渠道',
  missing_price: '缺价格',
  ready: '可用',
};

// 平台五档 low/medium/high/xhigh/max（§9.9）；思考关闭由开关承担，null 为不设默认档
const DEFAULT_LEVEL_OPTIONS = ['low', 'medium', 'high', 'xhigh', 'max'].map(level => ({
  value: level,
  label: level,
}));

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
  // 默认档下拉按该模型支持档位过滤；覆盖层已存值不在支持集内时给出提示与清除入口（服务端校验口径不变）
  const supportedLevels = Array.isArray(model.thinking_levels) ? model.thinking_levels : [];
  const defaultLevelOptions = DEFAULT_LEVEL_OPTIONS.filter(option => supportedLevels.includes(option.value));
  const storedDefault = model.default_level_override ?? null;
  const storedInvalid = storedDefault !== null
    && (supportedLevels.length === 0 || !supportedLevels.includes(storedDefault));
  const supportedText = supportedLevels.length > 0 ? supportedLevels.join('/') : '该模型暂无支持档位';

  const submit = async (rawValues: Partial<DrawerValues>) => {
    const values = {...initialValues(model), ...rawValues} as DrawerValues;
    if (Boolean(values.band_start) !== Boolean(values.band_end)) {
      form.setFields([{name: 'band_end', errors: ['请同时填写分时价起始与结束时刻']}]);
      return;
    }
    // 默认体验提交上架、默认思考档与可选显示名覆盖；空显示名由服务端恢复自动命名。
    const nextDisplay = values.display_name.trim();
    const displayChanged = nextDisplay !== (model.display_name ?? '');
    const defaults: ModelDefaultsRequest = {
      is_available: values.is_available,
      default_level: values.default_level ?? null,
      ...(displayChanged ? {display_name: nextDisplay} : {}),
    };
    // 表单与比较均以覆盖层实际存储值为准（default_level_override），不把快照推导的生效值回写覆盖存储值
    const storedDefault = model.default_level_override ?? null;
    const defaultsChanged =
      defaults.is_available !== model.is_available ||
      defaults.default_level !== storedDefault ||
      displayChanged;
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
        title={(
          <Flex align="center" gap={8}>
            <ModelIcon iconUrl={model.icon_url} size={24} />
            <span>{`配置模型 · ${model.label}`}</span>
          </Flex>
        )}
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
                column={2}
                items={[
                  {key: 'state', label: '当前状态', children: <StatusTag status={model.state} label={STATE_LABELS[model.state]} />},
                  {key: 'model', label: '模型标识', children: model.model_id, span: 2},
                  {key: 'provider', label: '供应商', children: model.provider || '—', span: 2},
                ]}
              />
              <Form.Item name="display_name" label="显示名称">
                <Input placeholder={autoDisplayName(model.model_id)} maxLength={96} allowClear />
              </Form.Item>
              <FormGrid>
                <Form.Item name="is_available" label="上架状态" valuePropName="checked">
                  <Switch />
                </Form.Item>
                <Form.Item name="default_level" label="默认思考档"
                  extra={(
                    <Flex vertical gap={2}>
                      <Typography.Text type="secondary">
                        {`当前生效：${model.default_level ?? '未设置（随快照推导或无档位）'}`}
                      </Typography.Text>
                      {storedInvalid && (
                        <Typography.Text type="warning">
                          {`已存默认档 ${storedDefault} 不属于模型支持档位（${supportedText}），保存会被拒绝，请清除或改选`}
                        </Typography.Text>
                      )}
                      {storedInvalid && (
                        <Button size="small" type="link" style={{padding: 0, width: 'fit-content'}}
                          onClick={() => form.setFieldValue('default_level', null)}>
                          清除默认档覆盖
                        </Button>
                      )}
                    </Flex>
                  )}>
                  <Select placeholder={supportedLevels.length === 0 ? '该模型无支持档位' : '不设默认档（随快照推导）'}
                    allowClear options={defaultLevelOptions} />
                </Form.Item>
              </FormGrid>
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

function autoDisplayName(modelId: string): string {
  const trimmed = modelId.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '');
  const value = trimmed || modelId;
  let segmentStart = true;
  return [...value].map(character => {
    if (character === '-' || character === '_' || character === ' ') {
      segmentStart = true;
      return character;
    }
    const code = character.charCodeAt(0);
    const next = segmentStart
      ? code >= 97 && code <= 122 ? String.fromCharCode(code - 32) : character
      : code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : character;
    segmentStart = false;
    return next;
  }).join('');
}

function initialValues(model: AdminModel): DrawerValues {
  return {
    is_available: model.is_available,
    default_level: model.default_level_override ?? null,
    display_name: model.display_name ?? '',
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
  if (defaults.display_name !== undefined) {
    diffRows.push({
      field: '显示名称',
      before: model.label,
      after: defaults.display_name || autoDisplayName(model.model_id),
    });
  }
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
      {field: '默认思考档（覆盖层）', before: model.default_level_override ?? null, after: defaults.default_level},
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

/**
 * 抽屉内失败文案：标准错误体展示 detail／code／trace_id；错误体既无 code 也无 trace_id
 *（空体、HTML、容器或框架默认错误 JSON）时才补 HTTP 状态码，避免只剩固定提示。
 */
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
