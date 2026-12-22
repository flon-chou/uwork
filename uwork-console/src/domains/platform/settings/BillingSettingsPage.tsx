// 计费设置页（US-PLT-20）：平台级元→积分兑换比例统一维护；三段式（状态摘要、设置卡片、底部固定保存条）。
// 保存二次确认展示重估影响面；提交即全量重估（单事务），就地展示服务端返回的重估报告。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Card, Col, Flex, Form, InputNumber, Row, Space, Typography, theme} from 'antd';
import {useEffect, useState} from 'react';
import {
  getExchangeRatio,
  updateExchangeRatio,
  type ExchangeRatioUpdateResult,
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
      <Form<BillingFormValues>
        aria-label="计费设置"
        form={form}
        layout="vertical"
        disabled={!ready || saving}
        onFinish={values => setPendingRatio(values.ratio)}
        style={{width: '100%'}}>
        <Space
          orientation="vertical"
          size={token.marginLG}
          style={{display: 'flex', width: '100%'}}>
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
      </Form>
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
