// 价格与倍率页（US-PLT-07 界面）：四维单价发布、物化倍率预览、基准模型行标注、
// 本地精算预览（§5.2.3/§5.10 算例基准）、upcoming 公告与提前天数配置（Q-8/Q-13）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Form, Input, InputNumber, Space, Table, Tabs, Tag} from 'antd';
import {useState} from 'react';
import {getPricing, getPricingConfig, putPricingConfig, publishModelPrice} from '@/api/model';
import ConfirmChange from '@/components/ConfirmChange';
import {BASE_STRUCTURE_PRICE, estimateRound, ratio, ratioDisplay} from './pricingMath';
import PageHeader from '@/components/PageHeader';

interface PriceForm {
  model_id: string;
  provider?: string;
  input_credits_per_ktok: number;
  output_credits_per_ktok: number;
  cache_read_credits_per_ktok: number;
  cache_write_credits_per_ktok: number;
  min_charge_credits: number;
  effective_from: string;
}

interface CalcForm {
  input_tokens: number;
  cache_read_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
}

export default function PricesPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const queryClient = useQueryClient();
  const pricing = useQuery({queryKey: ['pricing'], queryFn: getPricing});
  const config = useQuery({queryKey: ['pricing-config'], queryFn: getPricingConfig});
  const [pending, setPending] = useState<PriceForm | null>(null);
  const [leadDays, setLeadDays] = useState<number | null>(null);
  const [calc, setCalc] = useState<CalcForm>({
    input_tokens: 50000,
    cache_read_tokens: 35000,
    output_tokens: 8000,
    cache_write_tokens: 5000,
  });

  const publish = async () => {
    if (!pending) {
      return;
    }
    await publishModelPrice({
      model_id: pending.model_id,
      provider: pending.provider ?? '',
      cache_in_prompt_tokens: true,
      input_credits_per_ktok: Number(pending.input_credits_per_ktok),
      output_credits_per_ktok: Number(pending.output_credits_per_ktok),
      cache_read_credits_per_ktok: Number(pending.cache_read_credits_per_ktok),
      cache_write_credits_per_ktok: Number(pending.cache_write_credits_per_ktok),
      min_charge_credits: Number(pending.min_charge_credits ?? 0),
      effective_from: pending.effective_from,
    });
    message.success('价格已发布（新 rate_version，新轮次生效不追溯）');
    setPending(null);
    queryClient.invalidateQueries({queryKey: ['pricing']});
  };

  const models = pricing.data?.models ?? [];
  const pendingRatio = pending
    ? ratio(
        Number(pending.input_credits_per_ktok),
        Number(pending.output_credits_per_ktok),
        BASE_STRUCTURE_PRICE,
      )
    : null;
  const previewModel = models[0];
  const estimate = previewModel
    ? estimateRound(calc, {
        input_credits_per_ktok: previewModel.input_credits_per_ktok,
        output_credits_per_ktok: previewModel.output_credits_per_ktok,
        cache_read_credits_per_ktok: previewModel.cache_read_credits_per_ktok,
        cache_write_credits_per_ktok: previewModel.cache_write_credits_per_ktok,
      })
    : null;

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <PageHeader title="价格与倍率" description="四维单价发布与物化倍率（预览数值＝§5.10 算例基准）" />
      <Card>
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 12}}
          title={`倍率＝基准结构（输入:输出 3:1、缓存命中 0%、思考关闭）压缩（§5.2.2 唯一口径）；基准结构单价 ${BASE_STRUCTURE_PRICE}。基准模型在价格表标注；变更自新 rate_version 起对新轮次生效，不追溯历史账单。`}
        />
        <Table
          rowKey="model_id"
          size="small"
          dataSource={models}
          pagination={false}
          columns={[
            {
              title: '模型',
              dataIndex: 'model_id',
              key: 'model_id',
              render: (value: string) =>
                value === pricing.data?.base_model_id ? (
                  <Space>
                    {value}
                    <Tag>基准模型</Tag>
                  </Space>
                ) : (
                  value
                ),
            },
            {title: 'rate_version', dataIndex: 'rate_version', key: 'rv'},
            {title: '输入/千tok', dataIndex: 'input_credits_per_ktok', key: 'in'},
            {title: '输出/千tok', dataIndex: 'output_credits_per_ktok', key: 'out'},
            {title: '缓存读', dataIndex: 'cache_read_credits_per_ktok', key: 'cr'},
            {title: '缓存写', dataIndex: 'cache_write_credits_per_ktok', key: 'cw'},
            {title: '最低计费', dataIndex: 'min_charge_credits', key: 'min'},
            {
              title: '倍率（物化）',
              dataIndex: 'ratio',
              key: 'ratio',
              render: (value: number | null | undefined) =>
                value == null ? <Tag>未知</Tag> : ratioDisplay(value),
            },
          ]}
        />
        {(pricing.data?.upcoming?.length ?? 0) > 0 && (
          <Card size="small" title="即将生效（upcoming 公告）" style={{marginTop: 12}}>
            {pricing.data!.upcoming!.map(entry => (
              <Alert
                key={`${entry.model_id}-${entry.rate_version}`}
                type="warning"
                showIcon
                style={{marginBottom: 8}}
                title={`${entry.model_id} 新 rate_version ${entry.rate_version} 生效于 ${entry.effective_from}`}
                description={`输入 ${entry.old_price?.input_credits_per_ktok ?? '—'} → ${entry.new_price.input_credits_per_ktok}；输出 ${entry.old_price?.output_credits_per_ktok ?? '—'} → ${entry.new_price.output_credits_per_ktok}（积分/千 token）`}
              />
            ))}
          </Card>
        )}
      </Card>
      <Card title="发布新价格（版本化）">
        <Tabs
          items={[
            {
              key: 'publish',
              label: '发布',
              forceRender: true,
              children: (
                <Form
                  layout="vertical"
                  onFinish={values => setPending(values as PriceForm)}
                  initialValues={{
                    model_id: '',
                    provider: '',
                    input_credits_per_ktok: 0,
                    output_credits_per_ktok: 0,
                    cache_read_credits_per_ktok: 0,
                    cache_write_credits_per_ktok: 0,
                    min_charge_credits: 0,
                    effective_from: '',
                  }}>
                  <Space wrap>
                    <Form.Item name="model_id" label="model_id" rules={[{required: true}]}>
                      <Input />
                    </Form.Item>
                    <Form.Item name="provider" label="provider">
                      <Input />
                    </Form.Item>
                    <Form.Item name="effective_from" label="生效时间（ISO，如 2026-12-01T00:00:00Z）" rules={[{required: true}]}>
                      <Input style={{width: 280}} />
                    </Form.Item>
                  </Space>
                  <Space wrap>
                    {(
                      [
                        'input_credits_per_ktok',
                        'output_credits_per_ktok',
                        'cache_read_credits_per_ktok',
                        'cache_write_credits_per_ktok',
                        'min_charge_credits',
                      ] as const
                    ).map(field => (
                      <Form.Item
                        key={field}
                        name={field}
                        label={PRICE_FIELD_LABELS[field]}
                        rules={[{required: true}]}>
                        <InputNumber min={0} step={0.01} />
                      </Form.Item>
                    ))}
                  </Space>
                  {pendingRatio != null && pending && (
                    <Alert
                      type="info"
                      showIcon
                      style={{marginBottom: 12}}
                      title={`物化倍率预览：${ratioDisplay(pendingRatio)}（发布后即刻物化，全平台同一口径）`}
                    />
                  )}
                  <Button type="primary" htmlType="submit">
                    预览并发布（二次确认）
                  </Button>
                </Form>
              ),
            },
            {
              key: 'calc',
              label: '精算预览',
              forceRender: true,
              children: (
                <Space direction="vertical">
                  <Alert
                    type="info"
                    showIcon
                    title="本地精算预览（§5.10 算例口径；公式真源=软件设计，前端只作预览不落审计）"
                  />
                  <Space wrap>
                    <InputNumber
                      min={0}
                      value={calc.input_tokens}
                      addonBefore="输入 tokens"
                      onChange={v => setCalc({...calc, input_tokens: v ?? 0})}
                    />
                    <InputNumber
                      min={0}
                      value={calc.cache_read_tokens}
                      addonBefore="缓存读"
                      onChange={v => setCalc({...calc, cache_read_tokens: v ?? 0})}
                    />
                    <InputNumber
                      min={0}
                      value={calc.output_tokens}
                      addonBefore="输出"
                      onChange={v => setCalc({...calc, output_tokens: v ?? 0})}
                    />
                    <InputNumber
                      min={0}
                      value={calc.cache_write_tokens}
                      addonBefore="缓存写"
                      onChange={v => setCalc({...calc, cache_write_tokens: v ?? 0})}
                    />
                  </Space>
                  <Alert
                    type="success"
                    showIcon
                    title={`典型会话成本（首个模型 ${previewModel?.model_id ?? '—'}）：${estimate ?? '—'} 积分`}
                  />
                </Space>
              ),
            },
            {
              key: 'announce',
              label: '公告提前天数',
              forceRender: true,
              children: (
                <Space>
                  <InputNumber
                    min={0}
                    max={90}
                    value={leadDays ?? config.data?.announce_lead_days ?? 7}
                    addonBefore="提前天数"
                    onChange={v => setLeadDays(v ?? 7)}
                  />
                  <Button
                    onClick={async () => {
                      await putPricingConfig(leadDays ?? config.data?.announce_lead_days ?? 7);
                      message.success('公告提前天数已更新（upcoming 窗口即时生效）');
                      queryClient.invalidateQueries({queryKey: ['pricing-config']});
                      queryClient.invalidateQueries({queryKey: ['pricing']});
                    }}>
                    保存（二次确认）
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <ConfirmChange
        open={pending !== null}
        title={`发布 ${pending?.model_id ?? ''} 新价格`}
        diffRows={[
          {field: '输入/千tok', after: pending?.input_credits_per_ktok},
          {field: '输出/千tok', after: pending?.output_credits_per_ktok},
          {field: '缓存读', after: pending?.cache_read_credits_per_ktok},
          {field: '缓存写', after: pending?.cache_write_credits_per_ktok},
          {field: '最低计费', after: pending?.min_charge_credits},
          {field: '物化倍率', after: pendingRatio ? ratioDisplay(pendingRatio) : undefined},
        ]}
        impact={[
          '发布即物化用户口径倍率并生成新 rate_version',
          '到达生效时间后新轮次按新价结算、历史账单不追溯',
          '生效窗口内的未来版本将出现在 pricing.upcoming 公告数据中',
        ]}
        onConfirm={publish}
        onCancel={() => setPending(null)}
      />
    </Space>
  );
}

const PRICE_FIELD_LABELS: Record<string, string> = {
  input_credits_per_ktok: '输入/千tok',
  output_credits_per_ktok: '输出/千tok',
  cache_read_credits_per_ktok: '缓存读/千tok',
  cache_write_credits_per_ktok: '缓存写/千tok',
  min_charge_credits: '最低计费',
};
