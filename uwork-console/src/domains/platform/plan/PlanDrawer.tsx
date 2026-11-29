import {Alert, App, Button, Drawer, Form, Input, InputNumber, Select, Space, Switch} from 'antd';
import {useEffect, useState} from 'react';
import {
  createPlan,
  updatePlan,
  type Plan,
  type PlanAudience,
  type PlanBillingCycle,
  type PlanCreateInput,
  type PlanPatchRequest,
} from '@/api/plan';
import {ApiRequestError, formatApiError} from '@/api/http';
import {FormGrid, FormGridFull} from '@/components/FormGrid';

export interface PlanDrawerProps {
  plan: Plan | null;
  audience: PlanAudience;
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

export default function PlanDrawer({plan, audience, open, onClose, onSaved}: PlanDrawerProps) {
  const {message} = App.useApp();
  const [form] = Form.useForm<PlanDrawerValues>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selectedAudience = Form.useWatch('audience', form) ?? plan?.audience ?? audience;
  const status = Form.useWatch('status', form);

  useEffect(() => {
    if (!open) {
      return;
    }
    form.setFieldsValue({
      name: plan?.name ?? '',
      audience: plan?.audience ?? audience,
      price: plan?.price ?? 0,
      billing_cycle: plan?.billing_cycle ?? 'monthly',
      credits_included: plan?.credits_included ?? 1000,
      bonus_credits: plan?.bonus_credits ?? 0,
      validity_days: plan?.validity_days ?? 30,
      seat_count: plan?.seat_count ?? 1,
      status: plan?.status === 'active',
    });
    setError(null);
  }, [audience, form, open, plan]);

  const submit = async (values: PlanDrawerValues) => {
    setSaving(true);
    setError(null);
    const isTrial = values.audience === 'trial';
    const isOrganization = values.audience === 'organization';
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
        {error && <Alert type="error" showIcon title={error} />}
        <Form
          id="plan-form"
          form={form}
          layout="vertical"
          preserve={false}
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
            <Form.Item name="credits_included" label="包含积分" rules={[{required: true}]}>
              <InputNumber min={1} precision={0} style={{width: '100%'}} />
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
            <Alert type="info" showIcon title="新注册自动发放一次" style={{marginBottom: 16}} />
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
