// 概览页（UI-5）：平台经营与治理首页；只调列表/只读 GET，不请求能力/专家详情或 POST 探活。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {Suspense} from 'react';
import {MemoryRouter, useLocation} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import OverviewPage from '../OverviewPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const ALLOWED = new Set([
  '/api/v1/admin/channels',
  '/api/v1/admin/plans',
  '/api/v1/pricing',
  '/api/v1/admin/reconcile/monthly',
  '/api/v1/admin/reconcile/daily',
  '/api/v1/admin/reconcile/hourly',
  '/api/v1/admin/reconcile/unpaired',
]);

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function renderOverview() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LocationProbe />
        <Suspense fallback={null}>
          <OverviewPage />
        </Suspense>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function stubOverviewFetch(overrides: Record<string, unknown> = {}) {
  const bodies: Record<string, unknown> = {
    '/api/v1/admin/channels': [{
      id: 'ch1',
      name: '生产主渠道',
      provider: 'deepseek',
      provider_label: 'DeepSeek',
      icon_url: null,
      model_catalog: [],
      model_count: 12,
      custom_base_url: null,
      custom_protocol: null,
      status: 'active',
      api_key_configured: true,
      last_probe_at: null,
      last_probe_ok: null,
      last_probe_http_status: null,
      last_probe_latency_ms: null,
      updated_at: null,
    }],
    '/api/v1/admin/plans': [{plan_id: 'p1', status: 'active'}],
    '/api/v1/pricing': {rate_version: 3, models: []},
    '/api/v1/admin/reconcile/monthly': {
      month: '2026-12',
      order_revenue: '12800.00',
      user_charged_credits: '24500',
      platform_covered_credits: '320',
      upstream_cost: [{currency: 'CNY', cost: '4300.50'}],
      transition_grants_excluded_from_revenue: 12,
    },
    '/api/v1/admin/reconcile/daily': {healthy: true, violations: []},
    '/api/v1/admin/reconcile/hourly': {healthy: true, alerts: [], frozen_subjects: []},
    '/api/v1/admin/reconcile/unpaired': {items: [], total: 0},
    ...overrides,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const pathname = new URL(String(url), 'http://localhost').pathname;
    const body = bodies[pathname];
    const status = body && typeof body === 'object' && 'status' in body
      ? Number((body as {status: number}).status)
      : 200;
    return jsonResponse(status, body);
  }));
}

describe('OverviewPage（UI-5）', () => {
  it('首屏只渲染 4 个月度经营 MetricCard', async () => {
    stubOverviewFetch();
    const {container} = renderOverview();
    await screen.findByText('订单收入');

    expect(container.querySelectorAll('.ant-statistic')).toHaveLength(4);
    expect(screen.getByText('订单收入')).toBeInTheDocument();
    expect(screen.getByText('用户实扣')).toBeInTheDocument();
    expect(screen.getByText('平台承担尾差')).toBeInTheDocument();
    expect(screen.getByText('上游成本')).toBeInTheDocument();
    expect(screen.queryByText('已发布能力')).not.toBeInTheDocument();
    expect(screen.queryByText('已发布专家')).not.toBeInTheDocument();
    expect(screen.queryByText('快捷操作')).not.toBeInTheDocument();
  });

  it('治理三信号等宽排列，正常时使用中性勾选状态', async () => {
    stubOverviewFetch();
    renderOverview();
    const health = await screen.findByRole('region', {name: '治理健康摘要'});

    expect(within(health).getByText('每日对账')).toBeInTheDocument();
    expect(within(health).getByText('冻结主体')).toBeInTheDocument();
    expect(within(health).getByText('未配对告警')).toBeInTheDocument();
    expect(await within(health).findAllByText('正常')).toHaveLength(3);
    const columns = ['每日对账', '冻结主体', '未配对告警']
      .map(label => within(health).getByText(label).closest('.ant-col'));
    columns.forEach(column => expect(column).toHaveClass('ant-col-8'));
    expect(health.querySelector('.anticon-edit')).toBeNull();
    expect(health.querySelectorAll('.anticon-check-circle')).toHaveLength(3);
  });

  it('页面文案以平台经营与治理为定位', async () => {
    stubOverviewFetch();
    const {container} = renderOverview();
    await screen.findByText('订单收入');

    expect(container.textContent).toContain('查看平台经营、上游成本与治理风险');
    expect(container.textContent).not.toContain('查看市场供给、模型商业化与治理风险');
    expect(container.textContent).not.toContain('只读源指标');
    expect(container.textContent).not.toContain('不含正文');
    expect(container.textContent).not.toContain('恒等');
  });

  it('渲染月度经营数据与商业化次级概况', async () => {
    stubOverviewFetch();
    renderOverview();
    const revenueCard = screen.getByText('订单收入').closest('.ant-card') as HTMLElement;
    const chargedCard = screen.getByText('用户实扣').closest('.ant-card') as HTMLElement;
    const coveredCard = screen.getByText('平台承担尾差').closest('.ant-card') as HTMLElement;
    const costCard = screen.getByText('上游成本').closest('.ant-card') as HTMLElement;
    await vi.waitFor(() => expect(revenueCard).toHaveTextContent(/12[,]?800\.00/));
    expect(chargedCard).toHaveTextContent(/24[,]?500/);
    expect(coveredCard).toHaveTextContent('320');
    expect(costCard).toHaveTextContent('4300.50 CNY');
    const commerceCard = screen.getByText('商业化概况').closest('.ant-card') as HTMLElement;
    expect(within(commerceCard).getByText('启用渠道')).toBeInTheDocument();
    expect(within(commerceCard).getByText('当前价格版本')).toBeInTheDocument();
    expect(within(commerceCard).getByText('在售套餐')).toBeInTheDocument();
    expect(within(commerceCard).getByText('渠道模型')).toBeInTheDocument();
    expect(within(commerceCard).getByText('过渡代开')).toBeInTheDocument();
    expect(screen.queryByText(/本月过渡代开/)).not.toBeInTheDocument();
  });

  it('月度经营读取失败不影响治理与商业化概况', async () => {
    stubOverviewFetch({
      '/api/v1/admin/reconcile/monthly': {status: 500, detail: '月度对账读取失败'},
    });
    const {container} = renderOverview();
    expect(await screen.findAllByText('数据不可用')).toHaveLength(5);

    expect(container.querySelectorAll('.ant-statistic')).toHaveLength(4);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);
    expect(screen.getAllByText('数据不可用').length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText('商业化概况')).toBeInTheDocument();
    expect(screen.getByRole('region', {name: '治理健康摘要'})).toBeInTheDocument();
  });

  it('无对账差异时仍展示差异区与账目一致空态', async () => {
    stubOverviewFetch();
    renderOverview();
    await screen.findByText('订单收入');

    expect(screen.getByText('对账差异明细（0）')).toBeInTheDocument();
    expect(await screen.findByText('账目一致，无差异')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /对账差异明细/})).not.toBeInTheDocument();
  });

  it('有对账差异时直接展示明细，不收起', async () => {
    stubOverviewFetch({
      '/api/v1/admin/reconcile/daily': {healthy: false, violations: ['对账差异主体 acct/1']},
    });
    renderOverview();

    expect(await screen.findByText('对账差异明细（1）')).toBeInTheDocument();
    expect(await screen.findByText('对账差异主体 acct/1')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /对账差异明细/})).not.toBeInTheDocument();
  });

  it('风险待办聚合差异、冻结与未配对并保留钻取', async () => {
    stubOverviewFetch({
      '/api/v1/admin/reconcile/daily': {healthy: false, violations: ['对账差异主体 acct/1']},
      '/api/v1/admin/reconcile/hourly': {
        healthy: false,
        alerts: [],
        frozen_subjects: [{owner_type: 'org', owner_id: 'o1', version: 2}],
      },
      '/api/v1/admin/reconcile/unpaired': {items: [], total: 3},
    });
    renderOverview();
    const risk = await screen.findByText(/每日对账差异：对账差异主体 acct\/1/);
    const riskCard = screen.getByText('风险待办').closest('.ant-card') as HTMLElement;
    const text = riskCard.textContent ?? '';

    expect(text).toContain('冻结主体 org/o1（v2）');
    expect(text).toContain('未配对告警 3 条');
    expect(text.indexOf('每日对账差异')).toBeLessThan(text.indexOf('冻结主体'));
    await userEvent.click(risk);
    await vi.waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/ops/reconcile'),
    );
  });

  it('账期选择器与数据来源约束：仅平台经营/治理只读 GET', async () => {
    const calls: Array<{url: string; method: string}> = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      const pathname = new URL(target, 'http://localhost').pathname;
      calls.push({url: pathname, method: init?.method ?? 'GET'});
      if (pathname === '/api/v1/admin/channels') return jsonResponse(200, []);
      if (pathname === '/api/v1/admin/plans') return jsonResponse(200, []);
      if (pathname === '/api/v1/pricing') return jsonResponse(200, {rate_version: 1, models: []});
      if (pathname === '/api/v1/admin/reconcile/monthly') {
        return jsonResponse(200, {
          month: '2026-12',
          order_revenue: '0',
          user_charged_credits: '0',
          platform_covered_credits: '0',
          upstream_cost: [],
          transition_grants_excluded_from_revenue: 0,
        });
      }
      if (pathname === '/api/v1/admin/reconcile/daily') return jsonResponse(200, {healthy: true, violations: []});
      if (pathname === '/api/v1/admin/reconcile/hourly') return jsonResponse(200, {healthy: true, alerts: [], frozen_subjects: []});
      if (pathname === '/api/v1/admin/reconcile/unpaired') return jsonResponse(200, {items: [], total: 0});
      return jsonResponse(404, {status: 404, detail: 'not found'});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderOverview();
    await screen.findByText('订单收入');

    expect(screen.getByRole('combobox', {name: '账期'}).closest('.ant-select')).toHaveTextContent(/^\d{4}-\d{2}$/);
    expect(calls.filter(call => !ALLOWED.has(call.url))).toEqual([]);
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    expect(calls.some(call => call.url.includes('/capabilities'))).toBe(false);
    expect(calls.some(call => call.url.includes('/experts'))).toBe(false);
  });
});
