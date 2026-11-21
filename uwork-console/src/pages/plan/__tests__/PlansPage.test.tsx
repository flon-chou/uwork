// US-PLT-09/10 界面：全要素表单校验；版本 diff 渲染；已发布版本修改入口禁用（只能新建版本）；
// 体验套餐水位展示；上下架二次确认。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Plan} from '../../../api/plan';
import PlansPage from '../PlansPage';
import PlanVersionDiff from '../PlanVersionDiff';
import TrialPlanPage from '../TrialPlanPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const PLAN: Plan = {
  plan_id: 'pln1',
  code: 'monthly-std',
  audience: 'personal',
  status: 'published',
  versions: [
    {
      plan_id: 'pln1',
      version: 1,
      price: 19.9,
      currency: 'CNY',
      billing_cycle: 'monthly',
      credits_included: 2000,
      bonus_credits: 200,
      validity_days: 365,
      seat_count: null,
      status: 'published',
      published_at: '2026-11-01T00:00:00Z',
      limits: [{limit_key: 'max_concurrent_runs', limit_value: 1}],
    },
    {
      plan_id: 'pln1',
      version: 2,
      price: 29.9,
      currency: 'CNY',
      billing_cycle: 'monthly',
      credits_included: 3000,
      bonus_credits: 300,
      validity_days: 365,
      seat_count: null,
      status: 'draft',
      published_at: null,
      limits: [{limit_key: 'max_concurrent_runs', limit_value: 2}],
    },
  ],
};

function renderPage(node: React.ReactElement) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('PlansPage', () => {
  it('建新版本表单：audience/周期/限额入口渲染；必填校验', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [PLAN])));
    renderPage(<PlansPage />);
    expect(await screen.findByText('monthly-std')).toBeInTheDocument();
    expect(screen.getByText(/已发布\/已售版本不可原地修改，只能新建版本/)).toBeInTheDocument();
    await userEvent.click(screen.getByText('建新版本'));
    expect(await screen.findByText('版本号')).toBeInTheDocument();
    expect(screen.getByText('计费周期')).toBeInTheDocument();
    expect(screen.getByText(/限额键值行/)).toBeInTheDocument();
    expect(screen.getByText(/allowed_model:/)).toBeInTheDocument();
    // 空提交必填校验
    await userEvent.click(screen.getByRole('button', {name: '创建版本草稿'}));
    await vi.waitFor(() =>
      expect(document.querySelectorAll('.ant-form-item-explain-error').length).toBeGreaterThan(0),
    );
  });

  it('下架走二次确认（影响面说明）', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [PLAN]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await screen.findByText('monthly-std');
    await userEvent.click(screen.getByText('下架'));
    expect(screen.getByText(/二次确认：下架套餐 monthly-std/)).toBeInTheDocument();
    expect(screen.getByText(/公开套餐卡不再返回该套餐/)).toBeInTheDocument();
    expect(screen.getByText(/已购权益不受影响/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/plans/pln1/retire',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });

  // T13 页面-4 组件半边：版本级发布/退役入口此前不可达（PlanVersionDiff 无操作列）。
  it('draft 版本行有发布入口，经二次确认 POST publish', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [PLAN]));
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<PlansPage />);
    await screen.findByText('monthly-std');
    const expandIcon = container.querySelector('.ant-table-row-expand-icon');
    expect(expandIcon).not.toBeNull();
    await userEvent.click(expandIcon as HTMLElement);
    // v2 是 draft → 发布入口
    await userEvent.click(await screen.findByText('发布'));
    expect(screen.getByText(/二次确认：发布版本 2/)).toBeInTheDocument();
    expect(screen.getByText(/体验套餐发布后新注册自动发放/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/plans/pln1/versions/2/publish',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });

  it('published 版本行有退役入口，经二次确认 POST retire', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [PLAN]));
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<PlansPage />);
    await screen.findByText('monthly-std');
    const expandIcon = container.querySelector('.ant-table-row-expand-icon');
    expect(expandIcon).not.toBeNull();
    await userEvent.click(expandIcon as HTMLElement);
    // v1 是 published → 退役入口
    await userEvent.click(await screen.findByText('退役'));
    expect(screen.getByText(/二次确认：退役版本 1/)).toBeInTheDocument();
    expect(screen.getByText(/已购权益不受影响（按批次自身有效期）/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/plans/pln1/versions/1/retire',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });
});

describe('PlanVersionDiff', () => {
  it('版本 diff 渲染（仅变更字段）', async () => {
    render(<PlanVersionDiff plan={PLAN} />);
    expect(screen.getByText(/版本列表 · monthly-std/)).toBeInTheDocument();
    expect(screen.getByText(/差异轴由限额与组织策略配置驱动/)).toBeInTheDocument();
    const selects = screen.getAllByRole('combobox');
    await userEvent.click(selects[0]);
    await userEvent.click((await screen.findAllByTitle('v1'))[0]);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getAllByRole('combobox')[1]);
    await userEvent.click((await screen.findAllByTitle('v2')).at(-1)!);
    await vi.waitFor(() => {
      expect(screen.getByText('price')).toBeInTheDocument();
      expect(screen.getByText('credits_included')).toBeInTheDocument();
    });
    expect(screen.getAllByText('19.9').length).toBeGreaterThan(0);
    expect(screen.getAllByText('29.9').length).toBeGreaterThan(0);
  });

  it('已发布版本行只读呈现（修改入口=建新版本，无版本级编辑）', () => {
    render(<PlanVersionDiff plan={PLAN} />);
    // 版本表无「编辑」操作列——已发布版本不可原地修改（界面不提供入口）
    expect(screen.queryByText('编辑')).toBeNull();
  });
});

describe('TrialPlanPage', () => {
  it('水位展示与配置驱动说明', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.includes('trial-metrics')) {
          return jsonResponse(200, {active_lots: 42, granted_credits: 42000, granted_accounts: 42});
        }
        return jsonResponse(200, [
          {...PLAN, plan_id: 'pln-trial', code: 'trial-default', audience: 'trial'},
        ]);
      }),
    );
    renderPage(<TrialPlanPage />);
    await vi.waitFor(() => expect(screen.getAllByText('42').length).toBeGreaterThan(0));
    expect(screen.getByText('累计发放积分')).toBeInTheDocument();
    expect(screen.getByText(/1000 积分\/30 天\/全部公开模型/)).toBeInTheDocument();
    expect(screen.getAllByText('全部公开模型').length).toBeGreaterThan(0);
    expect(screen.getByText(/每账号每生命周期发放一次/)).toBeInTheDocument();
  });
});
