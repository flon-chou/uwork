// 计费设置页（US-PLT-20/21）：平台级元→积分兑换比例与平台用量画像；三段式（状态摘要、设置卡片、底部固定保存条）。
// 兑换比例保存二次确认展示重估影响面并全量重估；画像独立保存、不触发任何重估。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Col, Flex, Form, InputNumber, Row, Space, Typography, theme} from 'antd';
import {useEffect, useState} from 'react';
import {formatApiError} from '@/api/http';
import {
  getExchangeRatio,
  getUsageProfile,
  updateExchangeRatio,
  updateUsageProfile,
  type ExchangeRatioUpdateResult,
  type UsageProfileView,
} from '@/api/model';
import ConfirmChange from '@/components/ConfirmChange';
import MetricCard from '@/components/MetricCard';
import SectionTitle from '@/components/SectionTitle';
import {SaveBar, SaveBarSpacer} from '@/domains/platform/settings/SaveBar';
import {CONTROLS} from '@/theme/controls';

interface BillingFormValues {
  ratio: number | null;
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(8)));
}

function ratioText(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined) {
    return '未设置';
  }
  return `1 元 = ${formatNumber(ratio)} 积分`;
}

function skipReasonLabel(reason: string): string {
  if (reason === 'pending_future_version') {
    return '存在更晚待生效版本';
  }
  return reason;
}

export default function BillingSettingsPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<BillingFormValues>();
  const [baselineRatio, setBaselineRatio] = useState<number | null>(null);
  const [pendingRatio, setPendingRatio] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState<ExchangeRatioUpdateResult | null>(null);
  const query = useQuery({queryKey: ['exchange-ratio'], queryFn: getExchangeRatio});
  const watchedRatio = Form.useWatch('ratio', form);
  const ready = query.isSuccess && query.data !== undefined;
  const dirty = ready && watchedRatio !== undefined && watchedRatio !== baselineRatio;

  useEffect(() => {
    if (!query.data) {
      return;
    }
    setBaselineRatio(query.data.ratio);
    form.setFieldsValue({ratio: query.data.ratio});
  }, [query.data, form]);

  const reset = () => {
    form.setFieldsValue({ratio: baselineRatio});
  };

  const save = async () => {
    if (pendingRatio === null) {
      return;
    }
    setSaving(true);
    try {
      const result = await updateExchangeRatio({ratio: pendingRatio});
      setReport(result);
      setPendingRatio(null);
      setBaselineRatio(result.ratio);
      form.setFieldsValue({ratio: result.ratio});
      message.success('兑换比例已更新，平台级重估已生效');
      await queryClient.invalidateQueries({queryKey: ['exchange-ratio']});
      await queryClient.invalidateQueries({queryKey: ['plans']});
    } finally {
      setSaving(false);
    }
  };

  const affected = query.data?.affected;
  const impact = affected
    ? [
        `将重发 ${affected.models_to_republish} 个模型的平台价版本`,
        `${affected.models_pending_future} 个存在待生效版本的模型将跳过重估`,
        `将重算 ${affected.derived_plans} 个派生态套餐的包含积分`,
        `${affected.manual_plans} 个手工优惠套餐保持不变`,
        '立即生效并全量重估；历史账单与已购快照不变',
      ]
    : [];

  return (
    <>
      {query.isError && (
        <Alert
          type="error"
          showIcon
          title="兑换比例读取失败，请刷新页面后重试"
          style={{marginBottom: token.marginLG}}
        />
      )}
      {ready && query.data?.ratio === null && (
        <Alert
          type="warning"
          showIcon
          title="平台兑换比例未设置"
          description="设置前无法发布模型平台价，也无法创建或编辑非体验套餐。"
          style={{marginBottom: token.marginLG}}
        />
      )}
      <Row gutter={[token.marginMD, token.marginMD]} style={{marginBottom: token.marginLG}}>
        <Col xs={24} sm={8}>
          <MetricCard
            label="当前兑换比例"
            value={query.data ? ratioText(query.data.ratio) : '—'}
            loading={query.isLoading}
          />
        </Col>
        <Col xs={24} sm={8}>
          <MetricCard
            label="当前版本"
            value={query.data && query.data.version > 0 ? `v${query.data.version}` : '未设置'}
            loading={query.isLoading}
          />
        </Col>
        <Col xs={24} sm={8}>
          <MetricCard
            label="最近变更人"
            value={query.data?.updated_by ?? '—'}
            loading={query.isLoading}
          />
        </Col>
      </Row>
      <Space
        orientation="vertical"
        size={token.marginLG}
        style={{display: 'flex', width: '100%'}}>
        <Form<BillingFormValues>
          aria-label="计费设置"
          form={form}
          layout="vertical"
          disabled={!ready || saving}
          onFinish={values => setPendingRatio(values.ratio)}
          style={{width: '100%'}}>
          <Card
            title={
              <SectionTitle
                title="兑换比例"
                description="平台级唯一设置：模型平台价与套餐包含积分共用同一比例，发布时冻结进价格版本"
              />
            }
            style={{width: '100%'}}>
            <Row gutter={[token.marginLG, token.marginSM]}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="ratio"
                  label="兑换比例（1 元兑换积分，积分/元）"
                  validateTrigger="onChange"
                  rules={[
                    {
                      validator: async (_, value: number | null | undefined) => {
                        if (value === null || value === undefined) {
                          throw new Error('请输入兑换比例');
                        }
                        if (!Number.isFinite(value) || value <= 0) {
                          throw new Error('兑换比例必须为正数');
                        }
                        if (value >= 10_000_000_000) {
                          throw new Error('整数部分最多 10 位（DECIMAL(18,8)）');
                        }
                        const text = String(value);
                        const decimals = text.includes('.') ? text.split('.')[1].length : 0;
                        if (decimals > 8) {
                          throw new Error('最多 8 位小数（DECIMAL(18,8)）');
                        }
                      },
                    },
                  ]}
                  extra="必填正数，不设默认值；保存即版本递增并立即生效。"
                  style={{maxWidth: CONTROLS.measure, marginBottom: 0}}>
                  <InputNumber
                    min={0}
                    step={1}
                    placeholder="请输入兑换比例"
                    style={{width: '100%'}}
                  />
                </Form.Item>
              </Col>
            </Row>
          </Card>
        </Form>

        <UsageProfileCard />

        {report && (
          <Card
            title={
              <SectionTitle
                title="最近一次变更报告"
                description={`版本 v${report.version} 已生效（${ratioText(report.ratio)}）`}
              />
            }
            style={{width: '100%'}}>
            <Space orientation="vertical" size={token.marginXS} style={{width: '100%'}}>
              <Typography.Text>
                {`重发平台价模型 ${report.models_republished.length} 个${
                  report.models_republished.length > 0
                    ? `：${report.models_republished.join('、')}`
                    : ''
                }`}
              </Typography.Text>
              <Typography.Text>
                {`跳过模型 ${report.models_skipped.length} 个${
                  report.models_skipped.length > 0
                    ? `：${report.models_skipped
                        .map(item => `${item.model_id}（${skipReasonLabel(item.reason)}）`)
                        .join('、')}`
                    : ''
                }`}
              </Typography.Text>
              <Typography.Text>
                {`重算派生态套餐 ${report.plans_rederived} 个；保留手工优惠套餐 ${report.plans_manual_kept} 个`}
              </Typography.Text>
            </Space>
          </Card>
        )}
      </Space>
      <SaveBar
        dirty={dirty}
        saving={saving}
        onSave={() => form.submit()}
        onReset={reset}
      />
      <SaveBarSpacer />
      <ConfirmChange
        open={pendingRatio !== null}
        title="更新平台兑换比例"
        diffRows={[
          {
            field: '兑换比例',
            before: ratioText(baselineRatio),
            after: ratioText(pendingRatio),
          },
        ]}
        impact={impact}
        onConfirm={save}
        onCancel={() => setPendingRatio(null)}
      />
    </>
  );
}

interface UsageProfileFormValues {
  input_weight: number | null;
  output_weight: number | null;
  cache_read_weight: number | null;
  cache_write_weight: number | null;
}

const USAGE_WEIGHT_FIELDS: Array<{name: keyof UsageProfileFormValues; label: string}> = [
  {name: 'input_weight', label: '输入'},
  {name: 'output_weight', label: '输出'},
  {name: 'cache_read_weight', label: '缓存读'},
  {name: 'cache_write_weight', label: '缓存写'},
];

const WEIGHT_SUM_TOLERANCE = 1e-6;

function numericWeight(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function profileFormValues(profile: UsageProfileView): UsageProfileFormValues {
  return {
    input_weight: numericWeight(profile.input_weight),
    output_weight: numericWeight(profile.output_weight),
    cache_read_weight: numericWeight(profile.cache_read_weight),
    cache_write_weight: numericWeight(profile.cache_write_weight),
  };
}

function formatWeightSum(sum: number): string {
  return String(Number(sum.toFixed(6)));
}

function profileErrorMessage(cause: unknown): string {
  const failure = formatApiError(cause, '平台用量画像更新失败，请稍后重试');
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}

function UsageProfileCard() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<UsageProfileFormValues>();
  const [saving, setSaving] = useState(false);
  const query = useQuery({queryKey: ['usage-profile'], queryFn: getUsageProfile});
  const watched = Form.useWatch([], form) as Partial<UsageProfileFormValues> | undefined;
  const loaded = query.isSuccess && query.data !== undefined;

  useEffect(() => {
    if (!query.data) {
      return;
    }
    form.setFieldsValue(profileFormValues(query.data));
  }, [query.data, form]);

  const current: UsageProfileFormValues = {
    input_weight: numericWeight(watched?.input_weight),
    output_weight: numericWeight(watched?.output_weight),
    cache_read_weight: numericWeight(watched?.cache_read_weight),
    cache_write_weight: numericWeight(watched?.cache_write_weight),
  };
  const hasWeights = USAGE_WEIGHT_FIELDS.some(field => watched?.[field.name] !== undefined);
  const sum = USAGE_WEIGHT_FIELDS.reduce(
    (total, field) => total + (current[field.name] ?? 0),
    0,
  );
  const allPresent = USAGE_WEIGHT_FIELDS.every(field => current[field.name] !== null);
  const allInRange = allPresent && USAGE_WEIGHT_FIELDS.every(field => {
    const value = current[field.name] as number;
    return value >= 0 && value <= 1;
  });
  const sumMatches = allPresent && Math.abs(sum - 1) < WEIGHT_SUM_TOLERANCE;
  const sumValid = allInRange && sumMatches;
  const invalidHint = loaded && hasWeights && !sumValid
    ? !allPresent
      ? '请完整填写四组权重'
      : !sumMatches
        ? '四组权重之和须为 1'
        : '权重须为 0 到 1 之间的小数'
    : null;

  const save = async () => {
    if (saving || !query.data || !allPresent || !sumValid) {
      return;
    }
    setSaving(true);
    try {
      const result = await updateUsageProfile({
        input_weight: current.input_weight as number,
        output_weight: current.output_weight as number,
        cache_read_weight: current.cache_read_weight as number,
        cache_write_weight: current.cache_write_weight as number,
        expected_version: query.data.version,
      });
      form.setFieldsValue(profileFormValues(result));
      queryClient.setQueryData(['usage-profile'], result);
      message.success('平台用量画像已更新');
      await queryClient.invalidateQueries({queryKey: ['usage-profile']});
    } catch (cause) {
      message.error(profileErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card
      title={
        <SectionTitle
          title="平台用量画像"
          description="全平台共用的四维用量权重；仅用于计算客户端的相对消耗参考（比较用），不影响模型平台价、套餐积分与历史扣费"
        />
      }
      style={{width: '100%'}}>
      {query.isError && (
        <Alert
          type="error"
          showIcon
          title="平台用量画像读取失败，请刷新页面后重试"
          style={{marginBottom: token.marginMD}}
        />
      )}
      <Form<UsageProfileFormValues>
        aria-label="平台用量画像"
        form={form}
        layout="vertical"
        disabled={!loaded || saving}
        onFinish={() => void save()}>
        <Row gutter={[token.marginLG, token.marginSM]}>
          {USAGE_WEIGHT_FIELDS.map(field => (
            <Col xs={24} sm={12} md={6} key={field.name}>
              <Form.Item
                name={field.name}
                label={field.label}
                style={{marginBottom: 0}}>
                <InputNumber min={0} max={1} step={0.05} style={{width: '100%'}} />
              </Form.Item>
            </Col>
          ))}
        </Row>
        <Flex
          justify="space-between"
          align="center"
          gap={token.marginSM}
          wrap
          style={{marginTop: token.marginMD}}>
          <Space size={token.marginMD} wrap>
            <Typography.Text aria-live="polite">
              {`权重和：${loaded && hasWeights ? formatWeightSum(sum) : '—'}`}
            </Typography.Text>
            {invalidHint && <Typography.Text type="danger">{invalidHint}</Typography.Text>}
          </Space>
          <Space size={token.marginMD} wrap>
            {query.data && (
              <Typography.Text type="secondary">
                {`当前版本 v${query.data.version} · 最近变更人 ${query.data.updated_by ?? '—'}`}
              </Typography.Text>
            )}
            <Button
              type="primary"
              htmlType="button"
              disabled={!loaded || !sumValid || saving}
              loading={saving}
              onClick={() => void save()}>
              保存画像
            </Button>
          </Space>
        </Flex>
      </Form>
    </Card>
  );
}
