// US-PLT-17 界面：按模型聚合渲染、时间/模型/渠道过滤参数下发、P-8 阈值行高亮＋「异常升高」
// 标记、读取失败错误态（ReconcilePage 先例形制）；聚合内容不含正文（元数据级口径）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import IneffectivenessPage, {
  INEFFECTIVENESS_ALERT_THRESHOLD,
  type ModelIneffectivenessRow,
} from '../IneffectivenessPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function row(partial: Partial<ModelIneffectivenessRow>): ModelIneffectivenessRow {
  return {
    model_id: 'glm-5',
    total_events: 10,
    by_event_type: {param_ineffective: 1, empty_output: 2, thinking_risk: 0},
    param_ineffective_rate: 0.1,
    empty_output_codes: {
      EMPTY_ASSISTANT_OUTPUT: {count: 1, share: 0.5},
      UPSTREAM_EMPTY: {count: 1, share: 0.5},
    },
    by_finish_reason: {timeout: 1, interrupted: 0, complete: 9},
    ...partial,
  };
}

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <IneffectivenessPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('IneffectivenessPage', () => {
  it('主标签不暴露内部字段名（O10）：思考风险等用产品词', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          models: [row({model_id: 'glm-5', total_events: 10, param_ineffective_rate: 0.1})],
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText('glm-5')).toBeInTheDocument();
    expect(screen.queryByText('thinking_risk')).toBeNull();
    expect(screen.getAllByText('思考风险').length).toBeGreaterThan(0);
    expect(screen.queryByText('事件率（param_ineffective）')).toBeNull();
    expect(screen.getAllByText('参数不生效事件率').length).toBeGreaterThan(0);
  });

  it('空表区分筛选语境（O4）：有筛选给清空入口，无筛选给暂无事件', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, {models: []})));
    renderPage();
    expect(await screen.findByText('暂无诊断事件')).toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText('模型 ID（精确）'), 'glm-9');
    expect(await screen.findByText('当前筛选无数据')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '清空筛选'}));
    expect(await screen.findByText('暂无诊断事件')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('模型 ID（精确）')).toHaveValue('');
  });

  it('按模型聚合渲染：事件率/两码占比/完成原因分型；无正文键', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        models: [row({model_id: 'glm-5', total_events: 10, param_ineffective_rate: 0.1})],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    expect(await screen.findByText('glm-5')).toBeInTheDocument();
    expect(screen.getByText(/10.0%（1）/)).toBeInTheDocument(); // 事件率
    expect(screen.getByText(/EMPTY_ASSISTANT_OUTPUT 1（50.0%）/)).toBeInTheDocument();
    expect(screen.getByText(/UPSTREAM_EMPTY 1（50.0%）/)).toBeInTheDocument();
    expect(screen.getByText(/超时 1／中断 0／完成 9/)).toBeInTheDocument();
    // 元数据级口径：无 detail/正文列
    expect(screen.queryByText(/detail/)).not.toBeInTheDocument();
    // 阈值未命中：无异常标记
    expect(screen.queryByText('异常升高')).not.toBeInTheDocument();
    expect(screen.getByText('事件率达到 20% 时标记为异常升高')).toBeInTheDocument();
    expect(screen.queryByText(/P-8/)).not.toBeInTheDocument();
  });

  it('阈值标记：事件率 ≥ 阈值的行高亮＋「异常升高」；低阈值行不高亮', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          models: [
            row({model_id: 'risk-model', param_ineffective_rate: INEFFECTIVENESS_ALERT_THRESHOLD}),
            row({model_id: 'calm-model', param_ineffective_rate: 0.05}),
          ],
        })),
    );
    renderPage();
    expect(await screen.findByText('risk-model')).toBeInTheDocument();
    expect(screen.getByText('异常升高')).toBeInTheDocument();
    // 高亮行 class 标记（P-8：异常升高行高亮）
    const highlighted = document.querySelector('.ineffectiveness-alert-row');
    expect(highlighted).not.toBeNull();
    expect(highlighted?.textContent).toContain('risk-model');
    expect(highlighted?.textContent).not.toContain('calm-model');
  });

  it('过滤参数下发：模型/渠道输入触发带参请求', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return jsonResponse(200, {models: []});
      }),
    );
    renderPage();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    await userEvent.type(screen.getByPlaceholderText('模型 ID（精确）'), 'glm-5');
    await userEvent.type(screen.getByPlaceholderText('渠道 ID（精确）'), 'chan-a');
    await waitFor(() =>
      expect(calls.some(c => c.includes('model_id=glm-5') && c.includes('channel_id=chan-a'))).toBe(
        true,
      ),
    );
  });

  it('读取失败渲染问题体 detail（不静默）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(502, {
          type: 'about:blank',
          title: 'Bad Gateway',
          status: 502,
          code: 'INTERNAL_ERROR',
          detail: '聚合查询暂不可用',
        }),
      ),
    );
    renderPage();
    expect(await screen.findByText('聚合查询暂不可用')).toBeInTheDocument();
    expect(screen.getByText('聚合读取失败')).toBeInTheDocument();
  });
});
