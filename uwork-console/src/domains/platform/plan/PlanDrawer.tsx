import {
  Alert,
  App,
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Select,
  Space,
  Switch,
  Typography,
  theme,
} from 'antd';
import {useEffect, useState} from 'react';
import {
  createPlan,
  updatePlan,
  type Plan,
  type PlanAudience,
  type PlanBillingCycle,
  type PlanCreateInput,
  type PlanCreditSource,
  type PlanPatchRequest,
} from '@/api/plan';
import {ApiRequestError, formatApiError} from '@/api/http';
import {FormGrid, FormGridFull} from '@/components/FormGrid';

export interface PlanDrawerProps {
  plan: Plan | null;
  audience: PlanAudience;
  platformRatio: number | null;
  open: boolean;
  onClose: () => void;
  onSaved: (plan?: Plan) => void | Promise<void>;
}

interface PlanDrawerValues {
  name: string;
  audience: PlanAudience;
  price: number;
  billing_cycle: PlanBillingCycle;
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  status: boolean;
}

const AUDIENCE_OPTIONS = [
  {value: 'personal', label: '个人'},
  {value: 'organization', label: '组织'},
  {value: 'trial', label: '体验'},
];

const BILLING_OPTIONS = [
  {value: 'one_time', label: '一次性'},
  {value: 'monthly', label: '月付'},
  {value: 'yearly', label: '年付'},
];

function deriveCredits(price: number, ratio: number): number {
  return Number((price * ratio).toFixed(4));
}

export default function PlanDrawer({
  plan,
  audience,
  platformRatio,
  open,
  onClose,
  onSaved,
}: PlanDrawerProps) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const [form] = Form.useForm<PlanDrawerValues>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creditsSource, setCreditsSource] = useState<PlanCreditSource>('derived');
  const selectedAudience = Form.useWatch('audience', form) ?? plan?.audience ?? audience;
  const status = Form.useWatch('status', form);
  const priceValue = Form.useWatch('price', form);
  const creditsValue = Form.useWatch('credits_included', form);
  const isTrialAudience = selectedAudience === 'trial';
  const derivedCredits =
    !isTrialAudience && platformRatio !== null
      ? deriveCredits(Number(priceValue) || 0, platformRatio)
      : null;
  const manualDiff =
    derivedCredits !== null && creditsSource === 'manual' && creditsValue != null
      ? Number((Number(creditsValue) - derivedCredits).toFixed(4))
      : 0;

  useEffect(() => {
    if (!open) {
      return;
    }
    const nextAudience = plan?.audience ?? audience;
    const trial = nextAudience === 'trial';
    const initialPrice = plan?.price ?? 0;
    const initialCredits = plan
      ? plan.credits_included
      : trial
        ? 1000
        : platformRatio !== null
          ? deriveCredits(initialPrice, platformRatio)
          : 0;
    form.setFieldsValue({
      name: plan?.name ?? '',
      audience: nextAudience,
      price: initialPrice,
      billing_cycle: plan?.billing_cycle ?? 'monthly',
      credits_included: initialCredits,
      bonus_credits: plan?.bonus_credits ?? 0,
      validity_days: plan?.validity_days ?? 30,
      seat_count: plan?.seat_count ?? 1,
      status: plan?.status === 'active',
    });
    setCreditsSource(plan ? plan.credits_source : trial ? 'manual' : 'derived');
    setError(null);
  }, [audience, form, open, plan, platformRatio]);

  const handleValuesChange = (changed: Partial<PlanDrawerValues>) => {
    const nextAudience = changed.audience ?? form.getFieldValue('audience') ?? audience;
    if (nextAudience === 'trial') {
      setCreditsSource('manual');
      return;
    }
    if (platformRatio === null) {
      return;
    }
    if ('audience' in changed) {
      const currentPrice = Number(form.getFieldValue('price') ?? 0);
      setCreditsSource('derived');
      form.setFieldValue('credits_included', deriveCredits(currentPrice, platformRatio));
      return;
    }
    if ('price' in changed) {
      if (creditsSource !== 'manual') {
        form.setFieldValue(
          'credits_included',
          deriveCredits(Number(changed.price) || 0, platformRatio),
        );
      }
      return;
    }
    if ('credits_included' in changed) {
      const currentPrice = Number(form.getFieldValue('price')) || 0;
      const derived = deriveCredits(currentPrice, platformRatio);
      const value = Number(changed.credits_included);
      setCreditsSource(
        Number.isFinite(value) && Math.abs(value - derived) < 1e-9 ? 'derived' : 'manual',
      );
    }
  };

  const submit = async (values: PlanDrawerValues) => {
    setSaving(true);
    setError(null);
    const isTrial = values.audience === 'trial';
    const isOrganization = values.audience === 'organization';
    if (!isTrial && platformRatio === null) {
      setSaving(false);
      const detail = '平台兑换比例未设置，请先到系统设置「计费设置」维护';
      setError(detail);
      message.error(detail);
      return;
    }
    const status = values.status ? 'active' : 'disabled';
    try {
      if (plan) {
        const patch: PlanPatchRequest = {
          expected_config_version: plan.config_version,
          name: values.name.trim(),
          credits_included: values.credits_included,
          validity_days: values.validity_days,
          seat_count: isOrganization ? values.seat_count : null,
          status,
          ...(!isTrial
            ? {
                price: values.price,
                billing_cycle: values.billing_cycle,
                bonus_credits: values.bonus_credits,
              }
            : {}),
        };
        const updated = await updatePlan(plan.plan_id, patch);
        message.success('套餐已更新，只影响新订单与后续续费');
        await onSaved(updated);
        return;
      }
      const body: PlanCreateInput = {
        name: values.name.trim(),
        audience: values.audience,
        price: isTrial ? 0 : values.price,
        billing_cycle: isTrial ? 'one_time' : values.billing_cycle,
        credits_included: values.credits_included,
        bonus_credits: isTrial ? 0 : values.bonus_credits,
        validity_days: values.validity_days,
        seat_count: isOrganization ? values.seat_count : null,
        status,
      };
      const created = await createPlan(body);
      message.success('套餐已创建');
      await onSaved(created);
    } catch (cause) {
      if (plan && cause instanceof ApiRequestError && cause.problem.code === 'PLAN_CONFIG_CHANGED') {
        await onSaved();
        message.warning('套餐配置已变化，已刷新，请重新确认');
        return;
      }
      const failure = formatApiError(cause, '套餐保存失败，请稍后重试');
      const metadata = [
        failure.code,
        failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
      ].filter(Boolean);
      setError(`${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      title={plan ? '编辑套餐' : '新建套餐'}
      size={640}
      onClose={onClose}
      destroyOnHidden
      footer={
        <Space style={{width: '100%', justifyContent: 'flex-end'}}>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" htmlType="submit" form="plan-form" loading={saving}>
            保存
          </Button>
        </Space>
      }>
      <Space orientation="vertical" size={16} style={{width: '100%'}}>
        <Alert
          type={plan && status === false ? 'warning' : 'info'}
          showIcon
          title="保存只影响新订单与后续续费；当前周期、积分批次与账单不变。"
        />
        {!isTrialAudience && platformRatio === null && (
          <Alert
            type="warning"
            showIcon
            title="平台兑换比例未设置：暂不能创建或编辑非体验套餐"
            description={
              <Flex align="center" gap={token.marginXS} wrap>
                <Typography.Text>请先到系统设置「计费设置」维护平台兑换比例。</Typography.Text>
                <Button type="link" href="/ops/settings/billing" style={{padding: 0}}>
                  前往计费设置
                </Button>
              </Flex>
            }
          />
        )}
        {error && <Alert type="error" showIcon title={error} />}
        <Form
          id="plan-form"
          form={form}
          layout="vertical"
          preserve={false}
          onValuesChange={handleValuesChange}
          onFinish={submit}
          disabled={saving}>
          <FormGrid>
            <Form.Item name="name" label="套餐名称" rules={[{required: true, whitespace: true}]}>
              <Input placeholder="请输入套餐名称" />
            </Form.Item>
            <Form.Item name="audience" label="适用对象" rules={[{required: true}]}>
              <Select options={AUDIENCE_OPTIONS} disabled={plan !== null} />
            </Form.Item>
            {selectedAudience !== 'trial' && (
              <>
                <Form.Item name="price" label="价格" rules={[{required: true}]}>
                  <InputNumber min={0} step={0.01} style={{width: '100%'}} />
                </Form.Item>
                <Form.Item name="billing_cycle" label="计费周期" rules={[{required: true}]}>
                  <Select options={BILLING_OPTIONS} />
                </Form.Item>
                <Form.Item name="bonus_credits" label="赠送积分">
                  <InputNumber min={0} precision={0} style={{width: '100%'}} />
                </Form.Item>
              </>
            )}
            <Form.Item
              name="credits_included"
              label="包含积分"
              rules={[{required: true}]}
              extra={
                derivedCredits !== null ? (
                  <Flex vertical gap={2}>
                    <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                      {`按当前比例折算 ${derivedCredits}`}
                    </Typography.Text>
                    {creditsSource === 'manual' && manualDiff !== 0 && (
                      <Typography.Text type="warning" style={{fontSize: token.fontSizeSM}}>
                        {`当前手工优惠值较折算值${manualDiff > 0 ? '高' : '低'} ${Math.abs(manualDiff)}，不随价格或比例自动改写；改回折算值即回到派生态`}
                      </Typography.Text>
                    )}
                  </Flex>
                ) : undefined
              }>
              {selectedAudience === 'trial' ? (
                <InputNumber min={1} precision={0} style={{width: '100%'}} />
              ) : (
                <InputNumber min={0} step={1} style={{width: '100%'}} />
              )}
            </Form.Item>
            <Form.Item name="validity_days" label="有效期（天）">
              <InputNumber min={1} precision={0} style={{width: '100%'}} />
            </Form.Item>
            {selectedAudience === 'organization' && (
              <Form.Item name="seat_count" label="固定席位" rules={[{required: true}]}>
                <InputNumber min={1} precision={0} style={{width: '100%'}} />
              </Form.Item>
            )}
          </FormGrid>
          {selectedAudience === 'trial' && (
            <Alert type="info" showIcon title="新注册自动发放一次" style={{marginBottom: 'var(--ant-margin)'}} />
          )}
          <FormGrid>
            <FormGridFull>
              <Form.Item name="status" label="在售" valuePropName="checked">
                <Switch />
              </Form.Item>
            </FormGridFull>
          </FormGrid>
        </Form>
      </Space>
    </Drawer>
  );
}
