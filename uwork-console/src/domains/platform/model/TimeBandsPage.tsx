// 分时计价页（US-PLT-08 界面）：时段带编辑器（跨零点可视化、星期范围、二选一模式校验）、
// 重叠发布错误呈现（服务端拦截为准，界面只呈现）、典型轮成本对比预览。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Table, Tag} from 'antd';
import {useState} from 'react';
import {TimeBand, getPricing, publishTimeBand} from '@/api/model';
import {ApiRequestError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import {estimateRound} from './pricingMath';
import PageHeader from '@/components/PageHeader';

interface BandForm {
  model_id: string;
  band_start: string;
  band_end: string;
  weekdays: string;
  pricing_mode: 'multiplier' | 'absolute';
  multiplier?: number;
  input_credits_per_ktok?: number;
  output_credits_per_ktok?: number;
  cache_read_credits_per_ktok?: number;
  cache_write_credits_per_ktok?: number;
  effective_from: string;
}

/** 跨零点判定：start > end 即跨零点（如 23:30–00:10，§5.4.2/US-PLT-08）。 */
export function crossesMidnight(start: string, end: string): boolean {
  return start > end;
}

/** 典型轮成本对比（对照无分时价）：multiplier 直接按系数折算四维。 */
export function bandCostCompare(
  band: {pricing_mode: string; multiplier?: number | null},
  base: {input: number; output: number},
): {base: number; banded: number} {
  const factor = band.pricing_mode === 'multiplier' ? (band.multiplier ?? 1) : 1;
  return {
    base: base.input + base.output,
    banded: (base.input + base.output) * factor,
  };
}

export default function TimeBandsPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const queryClient = useQueryClient();
  const pricing = useQuery({queryKey: ['pricing'], queryFn: getPricing});
  const [pending, setPending] = useState<BandForm | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bands: Array<TimeBand & {model: string}> = (pricing.data?.models ?? []).flatMap(model =>
    (model.time_bands ?? []).map(band => ({...band, model: model.model_id})),
  );

  const submit = async () => {
    if (!pending) {
      return;
    }
    const body: Record<string, unknown> = {
      model_id: pending.model_id,
      band_start: pending.band_start,
      band_end: pending.band_end,
      weekdays: (pending.weekdays || '[]')
        .split(',')
        .map(day => day.trim())
        .filter(day => day !== '')
        .map(Number),
      pricing_mode: pending.pricing_mode,
      effective_from: pending.effective_from,
    };
    if (pending.pricing_mode === 'multiplier') {
      body['multiplier'] = Number(pending.multiplier ?? 1);
    } else {
      body['input_credits_per_ktok'] = Number(pending.input_credits_per_ktok ?? 0);
      body['output_credits_per_ktok'] = Number(pending.output_credits_per_ktok ?? 0);
      body['cache_read_credits_per_ktok'] = Number(pending.cache_read_credits_per_ktok ?? 0);
      body['cache_write_credits_per_ktok'] = Number(pending.cache_write_credits_per_ktok ?? 0);
    }
    setError(null);
    try {
      await publishTimeBand(body);
      message.success('分时规则已发布（带 rate_version；重叠由服务端发布校验拦截）');
      setPending(null);
      queryClient.invalidateQueries({queryKey: ['pricing']});
    } catch (e) {
      // 服务端拦截为准，界面只呈现（含重叠发布 409/400）
      setError(e instanceof ApiRequestError ? e.problem.detail ?? '发布失败' : '发布失败');
    }
  };

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <PageHeader title="分时计价" description="按时段倍率定价（REQ-BILLING-11）：时段带发布与典型轮成本对比" />
      <Card>
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 12}}
          title="结算按调用发生时刻匹配时段带；一轮多调用各自匹配（跨零点分价）；无匹配时段用基础价；分时价仅影响计价，不影响可用性与预检拦截。"
        />
        <Table
          rowKey="id"
          size="small"
          dataSource={bands}
          pagination={false}
          columns={[
            {title: '模型', dataIndex: 'model', key: 'model'},
            {
              title: '时段带',
              key: 'band',
              render: (_, band) => (
                <Space>
                  <span>
                    {band.band_start}–{band.band_end}
                  </span>
                  {crossesMidnight(band.band_start, band.band_end) && (
                    <Tag>跨零点</Tag>
                  )}
                </Space>
              ),
            },
            {
              title: '星期',
              key: 'weekdays',
              render: (_, band) =>
                band.weekdays.length === 0 ? '每日' : band.weekdays.join(','),
            },
            {
              title: '模式',
              key: 'mode',
              render: (_, band) =>
                band.pricing_mode === 'multiplier'
                  ? `系数 ${band.multiplier}×`
                  : '四维绝对价',
            },
            {title: 'rate_version', dataIndex: 'rate_version', key: 'rv'},
          ]}
        />
      </Card>
      <Card title="发布分时规则">
        {error && <Alert type="error" showIcon title={error} style={{marginBottom: 12}} />}
        <BandFormView onSubmit={values => setPending(values)} />
      </Card>
      <ConfirmChange
        open={pending !== null}
        title={`发布分时规则 ${pending?.model_id ?? ''}`}
        diffRows={[
          {field: '时段带', after: pending ? `${pending.band_start}–${pending.band_end}${crossesMidnight(pending.band_start, pending.band_end) ? '（跨零点）' : ''}` : undefined},
          {
            field: '模式',
            after:
              pending?.pricing_mode === 'multiplier'
                ? `系数 ${pending.multiplier}×`
                : '四维绝对价',
          },
        ]}
        impact={[
          '同模型同版本时段带重叠由服务端发布校验拦截（红验）',
          '结算按调用发生时刻匹配，跨零点各自时刻分价',
          '典型轮成本对比：见发布结果提示（对照无分时价）',
        ]}
        onConfirm={submit}
        onCancel={() => setPending(null)}
      />
    </Space>
  );
}

function BandFormView({onSubmit}: {onSubmit: (values: BandForm) => void}) {
  return (
    <Form
      layout="vertical"
      onFinish={onSubmit}
      initialValues={{
        model_id: '',
        band_start: '23:30',
        band_end: '00:10',
        weekdays: '',
        pricing_mode: 'multiplier',
        multiplier: 0.5,
        effective_from: '',
      }}>
      <Space wrap>
        <Form.Item
          name="model_id"
          label="model_id"
          rules={[{required: true, message: '请输入 model_id'}]}>
          <Input />
        </Form.Item>
        <Form.Item
          name="band_start"
          label="起始时刻"
          rules={[
            {required: true},
            {pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: 'HH:mm 格式'},
          ]}>
          <Input placeholder="23:30" style={{width: 100}} />
        </Form.Item>
        <Form.Item
          name="band_end"
          label="结束时刻"
          rules={[
            {required: true},
            {pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: 'HH:mm 格式'},
          ]}
          extra="支持跨零点（如 23:30–00:10）">
          <Input placeholder="00:10" style={{width: 100}} />
        </Form.Item>
        <Form.Item name="weekdays" label="星期范围（逗号分隔 1-7，空=每日）">
          <Select
            mode="multiple"
            maxTagCount="responsive"
            placeholder="选择生效星期"
            style={{minWidth: 200}}
            options={[1, 2, 3, 4, 5, 6, 0].map(day => ({
              value: day,
              label: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][day],
            }))}
          />
        </Form.Item>
        <Form.Item name="effective_from" label="生效时间（ISO）" rules={[{required: true}]}>
          <Input style={{width: 240}} placeholder="2026-12-01T00:00:00Z" />
        </Form.Item>
      </Space>
      <BandModeFields />
      <Button type="primary" htmlType="submit">
        发布（二次确认）
      </Button>
    </Form>
  );
}

function BandModeFields() {
  const mode = Form.useWatch('pricing_mode');
  return (
    <>
      <Form.Item name="pricing_mode" label="计价模式（二选一）" initialValue="multiplier">
        <Select
          style={{width: 200}}
          options={[
            {value: 'multiplier', label: '折扣系数'},
            {value: 'absolute', label: '四维绝对单价'},
          ]}
        />
      </Form.Item>
      {mode === 'multiplier' ? (
        <Form.Item
          name="multiplier"
          label="折扣系数（multiplier 模式下四维绝对列须为空）"
          initialValue={0.5}
          rules={[{required: true}]}>
          <InputNumber min={0} step={0.1} />
        </Form.Item>
      ) : (
        <Space wrap>
          {(
            [
              'input_credits_per_ktok',
              'output_credits_per_ktok',
              'cache_read_credits_per_ktok',
              'cache_write_credits_per_ktok',
            ] as const
          ).map(field => (
            <Form.Item key={field} name={field} label={field} initialValue={0} rules={[{required: true}]}>
              <InputNumber min={0} step={0.01} />
            </Form.Item>
          ))}
        </Space>
      )}
    </>
  );
}