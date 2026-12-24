import {
  Alert,
  App,
  Button,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  theme,
  Tooltip,
  Typography,
} from 'antd';
import {useEffect, useRef, useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {
  getExchangeRatio,
  publishModelPrice,
  publishProviderPrice,
  updateChannelModel,
  updateModelDefaults,
  type AdminModel,
  type ChannelModelPatchRequest,
  type ModelDefaultsRequest,
  type ModelPricePublishInput,
  type ProviderPricePublishInput,
} from '@/api/model';
import {ApiRequestError, formatApiError} from '@/api/http';
import ConfirmChange, {type DiffRow} from '@/components/ConfirmChange';
import DetailDrawer from '@/components/DetailDrawer';
import ModelIcon from '@/components/ModelIcon';
import StatusTag from '@/components/StatusTag';
import {CONTROLS} from '@/theme/controls';
import {THINKING_LEVEL_OPTIONS, thinkingLevelLabel} from './thinkingLevels';
import ModelPriceForm, {
  PlatformPriceForm,
  buildModelPriceInput,
  buildProviderPriceInput,
  hasPlatformPriceChanges,
  hasProviderPriceChanges,
  isInputOnlyBillingProfile,
  modelBillingProfile,
  platformPriceInitialValues,
  providerPriceInitialValues,
  validatePlatformPriceValues,
  validateProviderPriceValues,
  type PlatformPriceValues,
  type ProviderPriceValues,
} from './ModelPriceForm';

export interface ModelConfigDrawerProps {
  open: boolean;
  model: AdminModel | null;
  onClose: () => void;
  onSaved: () => void;
  onRefresh?: () => void;
}

interface DrawerValues extends ProviderPriceValues, PlatformPriceValues {
  default_level: string | null;
  display_name: string;
  embedding_dimensions: number | null;
}

type SaveStep = 'defaults' | 'embedding' | 'providerPrice' | 'price';

const SAVE_STEP_LABELS: Record<SaveStep, string> = {
  defaults: '默认体验',
  embedding: '向量维度',
  providerPrice: '供应商原价',
  price: '平台价',
};

interface PendingChange {
  title: string;
  defaultsChanged: boolean;
  defaults: ModelDefaultsRequest;
  embedding: {channelId: string; body: ChannelModelPatchRequest} | null;
  providerPrice: ProviderPricePublishInput | null;
  price: ModelPricePublishInput | null;
  diffRows: DiffRow[];
  impact: string[];
}

const STATE_VIEW: Record<AdminModel['state'], {label: string; status: string}> = {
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

const EMBEDDING_SOURCE_LABELS: Record<string, string> = {
  operator: '运营覆盖',
  registry: '模型登记',
  upstream: '上游快照（诊断保留，不参与维度判定）',
  unknown: '未知',
};

const PURPOSE_LABELS: Record<string, string> = {
  chat: '对话',
  embedding: '向量',
  rerank: '重排',
  unknown: '未确定',
};

const PROFILE_LABELS: Record<string, string> = {
  chat_token: '对话四维',
  embedding_input: '向量输入',
  rerank_input: '重排输入',
  unknown: '未确定',
};

// 平台五档 low/medium/high/xhigh/max（§9.9）；思考关闭由开关承担，null 为不设默认档（前端显示中文档名）
const DEFAULT_LEVEL_OPTIONS = THINKING_LEVEL_OPTIONS.map(option => ({...option}));

export default function ModelConfigDrawer({
  open,
  model,
  onClose,
  onSaved,
  onRefresh,
}: ModelConfigDrawerProps) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const [form] = Form.useForm<DrawerValues>();
  const embeddingDraft = Form.useWatch('embedding_dimensions', form) as number | null | undefined;
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partialSuccess, setPartialSuccess] = useState<string[]>([]);
  const completedSteps = useRef(new Set<SaveStep>());
  const exchangeRatioQuery = useQuery({
    queryKey: ['exchange-ratio'],
    queryFn: getExchangeRatio,
    enabled: open && model !== null,
  });
  const platformRatio = exchangeRatioQuery.data?.ratio ?? null;
  const ratioReady = exchangeRatioQuery.isSuccess;

  useEffect(() => {
    if (!open) {
      return;
    }
    setPending(null);
    setError(null);
    setPartialSuccess([]);
    completedSteps.current.clear();
  }, [model?.model_id, open]);

  if (!model) {
    return null;
  }
  const isEmbeddingModel = model.model_purpose === 'embedding';
  const isNonChatModel = model.model_purpose === 'embedding' || model.model_purpose === 'rerank';
  const embeddingDimensions = model.effective_dimension ?? model.embedding_dimensions ?? null;
  const embeddingSource = model.field_sources?.embedding_dimensions;
  const dimensionOptions = model.dimension_options ?? [];
  const dimensionDefault = model.dimension_default ?? null;
  const liveEmbeddingValue = embeddingDraft !== undefined ? embeddingDraft : embeddingDimensions;
  const inputOnlyProfile = isInputOnlyBillingProfile(modelBillingProfile(model));
  // 默认档下拉按该模型支持档位过滤；覆盖层已存值不在支持集内时给出提示与清除入口（服务端校验口径不变）
  // 区分「上游未提供/未知」（null）与「明确无档位」（空数组）
  const levelsKnown = Array.isArray(model.thinking_levels);
  const supportedLevels = levelsKnown ? model.thinking_levels as string[] : [];
  const defaultLevelOptions = DEFAULT_LEVEL_OPTIONS.filter(option => supportedLevels.includes(option.value));
  const storedDefault = model.default_level_override ?? null;
  const storedInvalid = storedDefault !== null
    && (supportedLevels.length === 0 || !supportedLevels.includes(storedDefault));
  const supportedText = supportedLevels.length > 0
    ? supportedLevels.map(level => thinkingLevelLabel(level)).join('/')
    : levelsKnown ? '该模型无支持档位' : '上游未提供';

  const submit = async (rawValues: Partial<DrawerValues>) => {
    const values = {...initialValues(model), ...rawValues} as DrawerValues;
    // 默认体验提交上架、默认思考档与可选显示名覆盖；空显示名由服务端恢复自动命名。
    const nextDisplay = values.display_name.trim();
    const displayChanged = nextDisplay !== (model.display_name ?? '');
    const defaults: ModelDefaultsRequest = {
      // 向量模型不参与上架：编辑默认档/显示名时不把未上架向量模型带入已下架态
      is_available: isNonChatModel && model.state !== 'disabled' ? true : model.is_available,
      default_level: values.default_level ?? null,
      ...(displayChanged ? {display_name: nextDisplay} : {}),
    };
    // 表单与比较均以覆盖层实际存储值为准（default_level_override），不把快照推导的生效值回写覆盖存储值
    const storedDefault = model.default_level_override ?? null;
    const defaultsChanged =
      defaults.default_level !== storedDefault ||
      displayChanged;
    // 历史价格版本未记录计价形态（价格版本待重发）：保存即按当前描述重新发布（原价形态不一致时先重发原价）
    const profileRepublish = model.state === 'price_profile_mismatch';
    const providerProfile = model.provider_price?.billing_profile;
    const providerProfileMismatch =
      profileRepublish
      && providerProfile !== undefined && providerProfile !== 'unknown'
      && model.billing_profile !== undefined && model.billing_profile !== 'unknown'
      && providerProfile !== model.billing_profile;
    const providerChanged = hasProviderPriceChanges(model, values) || providerProfileMismatch;
    const platformChanged = hasPlatformPriceChanges(model, values) || profileRepublish;
    // 向量维度：仅可从允许值选择有效维度；留空清除运营覆盖并回落登记默认维度
    const nextEmbedding = values.embedding_dimensions ?? null;
    let embeddingPatch: number | null | undefined;
    if (isEmbeddingModel) {
      if (nextEmbedding !== embeddingDimensions) {
        embeddingPatch = nextEmbedding;
      }
    }
    const embeddingChanged = embeddingPatch !== undefined;
    if (!defaultsChanged && !providerChanged && !platformChanged && !embeddingChanged) {
      message.info('模型配置未变更');
      return;
    }
    if (embeddingPatch !== undefined && embeddingPatch !== null
      && (!Number.isInteger(embeddingPatch) || embeddingPatch <= 0
        || dimensionOptions.length === 0 || !dimensionOptions.includes(embeddingPatch))) {
      const invalidEmbedding = dimensionOptions.length === 0
        ? '未登记维度规格，不能设置向量维度'
        : '向量维度必须从登记的允许值中选择';
      setError(invalidEmbedding);
      message.error(invalidEmbedding);
      return;
    }
    const embeddingChannelId = model.channel_ids[0] ?? null;
    if (embeddingChanged && embeddingChannelId === null) {
      const noChannel = '该模型尚未关联模型渠道，无法保存向量维度；请先在模型渠道添加模型';
      setError(noChannel);
      message.error(noChannel);
      return;
    }
    const embedding = embeddingPatch !== undefined && embeddingChannelId !== null
      ? {channelId: embeddingChannelId, body: {embedding_dimensions: embeddingPatch} as ChannelModelPatchRequest}
      : null;
    let providerPrice: ProviderPricePublishInput | null = null;
    let price: ModelPricePublishInput | null = null;
    if (providerChanged) {
      const invalidProvider = validateProviderPriceValues(values, inputOnlyProfile);
      if (invalidProvider) {
        setError(invalidProvider);
        message.error(invalidProvider);
        return;
      }
    }
    if (providerChanged || platformChanged) {
      if (!ratioReady) {
        const notReady = '平台兑换比例读取失败，请稍后重试';
        setError(notReady);
        message.error(notReady);
        return;
      }
      const invalidPlatform = validatePlatformPriceValues(values, platformRatio);
      if (invalidPlatform) {
        setError(invalidPlatform);
        message.error(invalidPlatform);
        return;
      }
      providerPrice = providerChanged ? buildProviderPriceInput(model, values) : null;
      price = buildModelPriceInput(model, values);
    }
    setError(null);
    const change = buildChange(model, values, defaultsChanged, defaults, embedding, providerPrice, price, platformRatio);
    completedSteps.current.clear();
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
      if (change.embedding) {
        const embeddingChange = change.embedding;
        await runStep('embedding', () => updateChannelModel(
          embeddingChange.channelId,
          model.model_id,
          embeddingChange.body,
        ));
      }
      if (change.providerPrice) {
        await runStep('providerPrice', () => publishProviderPrice(change.providerPrice!));
      }
      if (change.price) {
        await runStep('price', () => publishModelPrice(change.price!));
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
        width={880}
        onClose={close}
        footer={
          <Flex justify="flex-end" gap="small">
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
          </Flex>
        }>
        <Form
          key={model.model_id}
          id="model-config-form"
          className="model-config-form"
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
          <Flex vertical gap={12}>
            <Flex vertical gap={8}>
              <Typography.Title level={5} style={{margin: 0}}>
                基础配置
              </Typography.Title>
              <Flex gap={16} wrap align="center" style={{fontSize: token.fontSizeSM}}>
                <Flex align="center" gap={6}>
                  <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>当前状态</Typography.Text>
                  <Tooltip title={model.state_reason}>
                    <span
                      tabIndex={model.state_reason ? 0 : undefined}
                      aria-label={model.state_reason
                        ? `${STATE_VIEW[model.state].label}：${model.state_reason}`
                        : undefined}>
                      <StatusTag status={STATE_VIEW[model.state].status} label={STATE_VIEW[model.state].label} />
                    </span>
                  </Tooltip>
                </Flex>
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  供应商：{model.provider || '—'}
                </Typography.Text>
                <Typography.Text
                  type="secondary"
                  title={model.model_id}
                  style={{fontSize: token.fontSizeSM, flex: 1, minWidth: CONTROLS.fieldMd, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                  模型标识：{model.model_id}
                </Typography.Text>
              </Flex>
              <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                {`模型描述：用途 ${PURPOSE_LABELS[model.model_purpose ?? 'unknown'] ?? '未确定'} · 计价形态 ${PROFILE_LABELS[model.billing_profile ?? 'unknown'] ?? '未确定'} · 来源 ${model.descriptor_source ?? 'unknown'}`}
              </Typography.Text>
              <Row gutter={[16, 8]}>
                <Col xs={24} sm={12}>
                  <Form.Item name="display_name" label="显示名称">
                    <Input placeholder={autoDisplayName(model.model_id)} maxLength={96} allowClear />
                  </Form.Item>
                </Col>
                <Col xs={24} sm={12}>
                  <Form.Item name="default_level" label="默认思考档"
                    extra={(
                      <Flex vertical gap={2}>
                        <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                          {`当前生效：${model.default_level
                            ? thinkingLevelLabel(model.default_level)
                            : '未设置（随快照推导或无档位）'}`}
                        </Typography.Text>
                        {storedInvalid && (
                          <Typography.Text type="warning" style={{fontSize: token.fontSizeSM}}>
                            {`已存默认档 ${thinkingLevelLabel(storedDefault)} 不属于模型支持档位（${supportedText}），保存会被拒绝，请清除或改选`}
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
                    <Select placeholder={!levelsKnown
                      ? '上游未提供（可在渠道模型维护支持档位）'
                      : supportedLevels.length === 0 ? '该模型无支持档位' : '不设默认档（随快照推导）'}
                      allowClear options={defaultLevelOptions} />
                  </Form.Item>
                </Col>
              </Row>
              {isEmbeddingModel && (
                <Row gutter={[16, 8]}>
                  <Col xs={24} sm={12}>
                    <Form.Item
                      name="embedding_dimensions"
                      label="向量维度"
                      extra={(
                        <Flex vertical gap={2}>
                          {dimensionOptions.length === 0 ? (
                            <Typography.Text type="warning" style={{fontSize: token.fontSizeSM}}>
                              未登记维度规格：需先由运营补齐允许值与默认值，当前不可用于向量用途，禁止自由输入。
                            </Typography.Text>
                          ) : liveEmbeddingValue == null ? (
                            <Typography.Text type="warning" style={{fontSize: token.fontSizeSM}}>
                              向量维度未补齐：仅可从允许值中选择有效维度；当前不可用于向量用途，不路由、不计费。
                            </Typography.Text>
                          ) : (
                            <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                              {`来源：${EMBEDDING_SOURCE_LABELS[embeddingSource ?? 'unknown'] ?? '未知'}（当前生效 ${liveEmbeddingValue}，默认 ${dimensionDefault ?? '—'}；允许值：${dimensionOptions.join('/')}）${embeddingSource === 'operator' ? '；留空清除运营覆盖并回落登记默认维度' : ''}`}
                            </Typography.Text>
                          )}
                        </Flex>
                      )}>
                      <Select
                        allowClear
                        disabled={dimensionOptions.length === 0}
                        placeholder={dimensionOptions.length === 0
                          ? '未登记维度规格'
                          : dimensionDefault != null ? `默认（${dimensionDefault}）` : '未补齐'}
                        style={{width: CONTROLS.fieldMd}}
                        options={dimensionOptions.map(dimension => ({
                          value: dimension,
                          label: dimension === dimensionDefault ? `${dimension}（默认）` : String(dimension),
                        }))}
                      />
                    </Form.Item>
                  </Col>
                </Row>
              )}
            </Flex>
            <Flex vertical gap={8} style={{paddingTop: 10, borderTop: `1px solid ${token.colorBorderSecondary}`}}>
              <Flex justify="space-between" align="baseline" gap={12} wrap>
                <Typography.Title level={5} style={{margin: 0}}>
                  供应商原价
                </Typography.Title>
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  {model.provider_price
                    ? `币种与单位：${model.provider_price.currency} / ${model.provider_price.price_unit}（随上游同步）`
                    : '币种与单位随上游同步'}
                </Typography.Text>
              </Flex>
              <ModelPriceForm model={model} />
            </Flex>
            <Flex vertical gap={8} style={{paddingTop: 10, borderTop: `1px solid ${token.colorBorderSecondary}`}}>
              <Typography.Title level={5} style={{margin: 0}}>
                平台价格设置
              </Typography.Title>
              <PlatformPriceForm
                model={model}
                platformRatio={platformRatio}
                ratioPending={exchangeRatioQuery.isPending}
              />
            </Flex>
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
    default_level: model.default_level_override ?? null,
    display_name: model.display_name ?? '',
    embedding_dimensions: model.effective_dimension ?? model.embedding_dimensions ?? null,
    ...providerPriceInitialValues(model),
    ...platformPriceInitialValues(model),
  };
}

function stateSummary(state: string, price: number | null): string {
  if (state === 'priced') return `有价 ${price ?? '—'}`;
  if (state === 'declared_free') return '运营声明不收费（按 0 计）';
  if (state === 'not_applicable') return '不适用';
  return '未提供待补齐';
}

function buildChange(
  model: AdminModel,
  values: DrawerValues,
  defaultsChanged: boolean,
  defaults: ModelDefaultsRequest,
  embedding: PendingChange['embedding'],
  providerPrice: ProviderPricePublishInput | null,
  price: ModelPricePublishInput | null,
  platformRatio: number | null,
): PendingChange {
  const diffRows: DiffRow[] = [];
  const impact: string[] = [];
  if (embedding) {
    const afterValue = embedding.body.embedding_dimensions;
    diffRows.push({
      field: '向量维度',
      before: model.effective_dimension ?? model.embedding_dimensions ?? '未补齐',
      after: afterValue === null ? '清除运营覆盖（回落登记默认维度）' : afterValue,
    });
  }
  if (defaults.display_name !== undefined) {
    diffRows.push({
      field: '显示名称',
      before: model.label,
      after: defaults.display_name || autoDisplayName(model.model_id),
    });
  }
  let title = `更新${model.label}配置`;
  if (providerPrice) {
    title = price ? `发布${model.label}原价与平台价` : `发布${model.label}供应商原价`;
    diffRows.push({field: '原价币种/单位', after: `${providerPrice.currency} / ${providerPrice.price_unit}`});
    diffRows.push({
      field: '输入（缓存未命中）',
      after: stateSummary(providerPrice.input_uncached_state, providerPrice.input_uncached_price),
    });
    diffRows.push({
      field: '缓存命中',
      after: stateSummary(providerPrice.cache_read_state, providerPrice.cache_read_price),
    });
    diffRows.push({
      field: '缓存写入',
      after: stateSummary(providerPrice.cache_write_state, providerPrice.cache_write_price),
    });
    diffRows.push({
      field: '输出',
      after: stateSummary(providerPrice.output_state, providerPrice.output_price),
    });
    if (providerPrice.thinking_output_price !== null) {
      diffRows.push({field: '思考模式输出价', after: providerPrice.thinking_output_price});
    }
    if (providerPrice.tiers.length > 0) {
      diffRows.push({field: '阶梯原价档位', after: `${providerPrice.tiers.length} 档`});
    }
    if (providerPrice.time_bands.length > 0) {
      diffRows.push({field: '忙闲时段', after: `${providerPrice.time_bands.length} 个时段`});
    }
  }
  if (price) {
    title = providerPrice ? `发布${model.label}原价与平台价` : `发布${model.label}平台价`;
    diffRows.push({field: '模型系数', before: model.coefficient, after: price.coefficient});
    diffRows.push({field: '最低计费', before: model.min_charge_credits, after: price.min_charge_credits});
    diffRows.push({field: '生效时间', after: formatInstant(price.effective_from)});
    const preview = derivePlatformSummary(values, platformRatio,
      isInputOnlyBillingProfile(modelBillingProfile(model)));
    if (preview) {
      diffRows.push({field: '平台价（输入/输出）', after: preview});
    }
  }
  if (providerPrice || price) {
    impact.push('新价格仅影响后续调用，历史账单不追溯；原价维度未补齐或系数未填时模型不可用。');
  }
  if (defaultsChanged && !price && !providerPrice) {
    diffRows.push(
      {
        field: '默认思考档（覆盖层）',
        before: model.default_level_override ? thinkingLevelLabel(model.default_level_override) : null,
        after: defaults.default_level ? thinkingLevelLabel(defaults.default_level) : null,
      },
    );
  }
  return {title, defaultsChanged, defaults, embedding, providerPrice, price, diffRows, impact};
}

function derivePlatformSummary(values: DrawerValues, platformRatio: number | null, inputOnly = false): string | null {
  const factor = (Number(platformRatio) || 0) * (Number(values.coefficient) || 0);
  if (factor <= 0) return null;
  const convert = (price: number | null) => {
    if (price === null || price === undefined) return '待补齐';
    if (price === 0) return '0';
    return String(Number((price * factor).toFixed(6)));
  };
  if (inputOnly) {
    return `输入 ${convert(values.input_uncached_price)}（其余维度不适用；Batch 未接入）`;
  }
  return `${convert(values.input_uncached_price)} / ${convert(values.output_price)}`;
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
