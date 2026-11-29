// 模型参数不生效率聚合页（US-PLT-17；§9.5 诊断上送与聚合；T-c06）：
// 按模型聚合事件率＋空正文两错误码占比＋完成原因分型统计（不断言错因）；
// 过滤＝时间区间＋模型＋渠道（复用对账查询先例）；告警形态 MVP＝阈值标记
// （事件率 ≥ 阈值的行高亮＋「异常升高」标记，不新建通知通道）。
// 元数据级口径：仅计数聚合，无正文（REQ-QUALITY-04）。

import {CONTROLS} from '@/theme/controls';
import {useQuery} from '@tanstack/react-query';
import {Alert, Button, Card, DatePicker, Input, Space, Tag, Typography, theme} from 'antd';
import type {TableProps} from 'antd';
import {useState} from 'react';
import {request, ApiRequestError} from '@/api/http';
import DataTable from '@/components/DataTable';
import PageHeader from '@/components/PageHeader';
import StatusTag from '@/components/StatusTag';
import {numericCell} from '@/components/DataTable';

/** 阈值：param_ineffective 事件率 ≥ 20% 视为异常升高（MVP 标记值，不建通知通道）。 */
export const INEFFECTIVENESS_ALERT_THRESHOLD = 0.2;

interface CodeShare {
  count: number;
  share: number;
}

export interface ModelIneffectivenessRow {
  model_id: string;
  total_events: number;
  by_event_type: {param_ineffective: number; empty_output: number; thinking_risk: number};
  param_ineffective_rate: number;
  empty_output_codes: {EMPTY_ASSISTANT_OUTPUT: CodeShare; UPSTREAM_EMPTY: CodeShare};
  by_finish_reason: {timeout: number; interrupted: number; complete: number};
}

interface AggregateView {
  models: ModelIneffectivenessRow[];
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export default function IneffectivenessPage() {
  const {token} = theme.useToken();
  const [range, setRange] = useState<[string | null, string | null]>([null, null]);
  const [modelId, setModelId] = useState('');
  const [channelId, setChannelId] = useState('');

  const params = new URLSearchParams();
  if (range[0]) params.set('from', range[0]);
  if (range[1]) params.set('to', range[1]);
  if (modelId) params.set('model_id', modelId);
  if (channelId) params.set('channel_id', channelId);
  const query = params.toString();
  const hasFilters = Boolean(range[0] || range[1] || modelId || channelId);
  const clearFilters = () => {
    setRange([null, null]);
    setModelId('');
    setChannelId('');
  };

  const aggregate = useQuery({
    queryKey: ['model-ineffectiveness', query],
    queryFn: () =>
      request<AggregateView>(`/api/v1/admin/model-ineffectiveness${query ? `?${query}` : ''}`),
    retry: false,
  });

  const columns: TableProps<ModelIneffectivenessRow>['columns'] = [
    {
      title: '模型',
      dataIndex: 'model_id',
      render: (_, row) => (
        <Space>
          <span>{row.model_id}</span>
          {row.param_ineffective_rate >= INEFFECTIVENESS_ALERT_THRESHOLD && (
            <StatusTag status="failed" label="异常升高" />
          )}
        </Space>
      ),
    },
    {title: '总事件', dataIndex: 'total_events', align: 'right', onCell: numericCell},
    {
      // 主标签用产品词（O10）；字段名仅保留在技术详情语境
      title: '参数不生效事件率',
      dataIndex: 'param_ineffective_rate',
      align: 'right',
      onCell: numericCell,
      render: (rate: number, row) =>
        `${percent(rate)}（${row.by_event_type.param_ineffective}）`,
    },
    {
      title: '空正文两码占比',
      key: 'codes',
      render: (_, row) =>
        [
          `EMPTY_ASSISTANT_OUTPUT ${row.empty_output_codes.EMPTY_ASSISTANT_OUTPUT.count}（${percent(
            row.empty_output_codes.EMPTY_ASSISTANT_OUTPUT.share,
          )}）`,
          `UPSTREAM_EMPTY ${row.empty_output_codes.UPSTREAM_EMPTY.count}（${percent(
            row.empty_output_codes.UPSTREAM_EMPTY.share,
          )}）`,
        ].join('；'),
    },
    {
      title: '完成原因分型',
      key: 'finish',
      render: (_, row) =>
        `超时 ${row.by_finish_reason.timeout}／中断 ${row.by_finish_reason.interrupted}／完成 ${row.by_finish_reason.complete}`,
    },
    {
      title: '思考风险',
      dataIndex: ['by_event_type', 'thinking_risk'],
    },
  ];

  return (
    <>
      <PageHeader
        title="模型不生效率"
        description="按模型聚合「参数不生效/空正文」诊断（按完成原因分型，不断言错因）；元数据级口径，不含任何正文"
      />
      <Card>
        <Space style={{marginBottom: token.margin}} wrap>
          {/* RangePicker 输出 ISO 区间（组件保证格式；选完一次请求，无逐键触发） */}
          <DatePicker.RangePicker
            showTime
            onChange={(_, dateStrings) => {
              if (Array.isArray(dateStrings) && dateStrings[0] && dateStrings[1]) {
                setRange([
                  new Date(dateStrings[0]).toISOString(),
                  new Date(dateStrings[1]).toISOString(),
                ]);
              } else {
                setRange([null, null]);
              }
            }}
          />
          <Input
            placeholder="模型 ID（精确）"
            style={{width: CONTROLS.inputMd}}
            value={modelId}
            onChange={e => setModelId(e.target.value)}
          />
          <Input
            placeholder="渠道 ID（精确）"
            style={{width: CONTROLS.inputMd}}
            value={channelId}
            onChange={e => setChannelId(e.target.value)}
          />
          <Tag>事件率达到 20% 时标记为异常升高</Tag>
        </Space>
        {aggregate.isError && (
          <Alert
            type="error"
            showIcon
            style={{marginBottom: token.margin}}
            title="聚合读取失败"
            description={
              aggregate.error instanceof ApiRequestError
                ? aggregate.error.problem.detail ?? `HTTP ${aggregate.error.problem.status}`
                : '请检查网络后重试'
            }
          />
        )}
        <DataTable
          size="small"
          rowKey="model_id"
          dataSource={aggregate.data?.models ?? []}
          pagination={false}
          emptyText={
            // 空表区分筛选语境（O4）：有筛选给清空入口，无筛选给暂无事件
            hasFilters ? (
              <Space orientation="vertical" size={token.marginXXS}>
                <Typography.Text type="secondary">当前筛选无数据</Typography.Text>
                <Button size="small" onClick={clearFilters}>
                  清空筛选
                </Button>
              </Space>
            ) : (
              <Typography.Text type="secondary">暂无诊断事件</Typography.Text>
            )
          }
          rowClassName={row =>
            row.param_ineffective_rate >= INEFFECTIVENESS_ALERT_THRESHOLD
              ? 'ineffectiveness-alert-row'
              : ''
          }
          onRow={row => ({
            // 异常升高行高亮：token 取色（主题感知；无全局 CSS 依赖）
            style:
              row.param_ineffective_rate >= INEFFECTIVENESS_ALERT_THRESHOLD
                ? {background: token.colorWarningBg}
                : undefined,
          })}
          columns={columns}
        />
      </Card>
    </>
  );
}
