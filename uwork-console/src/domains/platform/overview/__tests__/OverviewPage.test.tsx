// 概览页（UI-5）：只读源指标渲染真实数据（元数据级）；只调列表/只读 GET——
// 禁专家/制品 detail 与 POST 探活（约束落测试）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@/test/render';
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

/** 允许的只读端点集合（§7.1 数据来源约束）；断言无越界调用。 */
const ALLOWED = new Set([
  '/api/v1/admin/capabilities',
  '/api/v1/admin/experts',
  '/api/v1/admin/channels',
  '/api/v1/admin/plans',
  '/api/v1/pricing',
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

describe('OverviewPage（UI-5）', () => {
  function stubOverviewFetch() {
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target === '/api/v1/admin/channels') return jsonResponse(200, []);
      if (target === '/api/v1/admin/plans') return jsonResponse(200, []);
      if (target === '/api/v1/pricing') return jsonResponse(200, {rate_version: 0, models: []});
      if (target === '/api/v1/admin/reconcile/daily') return jsonResponse(200, {healthy: true, violations: []});
      if (target === '/api/v1/admin/reconcile/hourly') return jsonResponse(200, {healthy: true, frozen_subjects: []});
      if (target === '/api/v1/admin/reconcile/unpaired') return jsonResponse(200, {items: [], total: 0});
      return jsonResponse(200, {items: [], total: 0});
    }));
  }

  it('概览指标使用固定四列/三列栅格', async () => {
    stubOverviewFetch();
    const {container} = renderOverview();
    expect(await screen.findByText('已发布能力')).toBeInTheDocument();
    // 市场供给组 4 项 → lg=6；商业化/治理组各 3 项 → lg=8
    expect(container.querySelectorAll('.ant-col-lg-6').length).toBeGreaterThanOrEqual(4);
    expect(container.querySelectorAll('.ant-col-lg-8').length).toBeGreaterThanOrEqual(3);
  });

  it('展示数据截至时间（最早成功源）', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-11-29T08:00:00Z').getTime());
    stubOverviewFetch();
    renderOverview();
    expect(await screen.findByText(/数据截至/)).toBeInTheDocument();
  });

  it('渲染真实只读指标（供给/模型/计费/治理）', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target === '/api/v1/admin/capabilities') {
          return jsonResponse(200, {
            items: [
              {capability_id: 'c1', kind: 'skill', publisher: 'p', display_name: '已发布技能', status: 'published'},
              {capability_id: 'c2', kind: 'skill', publisher: 'p', display_name: '草稿技能', status: 'draft'},
            ],
            total: 2,
          });
        }
        if (target === '/api/v1/admin/experts') {
          return jsonResponse(200, {items: [{expert_id: 'e1', display_name: '已发布专家', status: 'published'}], total: 1});
        }
        if (target === '/api/v1/admin/channels') {
          return jsonResponse(200, [{id: 'ch1', status: 'active'}]);
        }
        if (target === '/api/v1/admin/plans') {
          return jsonResponse(200, [{plan_id: 'p1', status: 'active'}]);
        }
        if (target === '/api/v1/pricing') {
          return jsonResponse(200, {rate_version: 3, models: []});
        }
        if (target === '/api/v1/admin/reconcile/daily') {
          return jsonResponse(200, {healthy: true, violations: []});
        }
        if (target === '/api/v1/admin/reconcile/hourly') {
          return jsonResponse(200, {healthy: true, alerts: [], frozen_subjects: []});
        }
        return jsonResponse(200, {items: [], total: 0});
      }),
    );
    const {container} = renderOverview();
    await vi.waitFor(() => {
      // 待办含草稿能力（capabilities 查询完成后才有；锚真实数据出现）
      expect(container.textContent).toContain('待上传/发布');
    });
    expect(container.textContent).toContain('已发布能力');
    expect(container.textContent).toContain('恒等');
    expect(container.textContent).toContain('草稿技能');
    expect(screen.getByText('待办')).toBeInTheDocument();
    expect(screen.getByText('快捷入口')).toBeInTheDocument();
    expect(screen.getByText('对账差异明细（每日口径）')).toBeInTheDocument();
    expect(screen.getByText('价格版本')).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '市场供给', level: 2})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '模型商业化', level: 2})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: '治理风险', level: 2})).toBeInTheDocument();
    expect(screen.queryByText('rate_version')).not.toBeInTheDocument();
    expect(errorSpy.mock.calls.flat().join(' ')).not.toMatch(/deprecated/);
  });

  it('数据来源约束：仅列表/只读 GET，无 detail、无 POST 探活（约束落测试）', async () => {
    const calls: Array<{url: string; method: string}> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const target = String(url);
        const method = init?.method ?? 'GET';
        calls.push({url: target, method});
        if (target === '/api/v1/admin/capabilities') {
          return jsonResponse(200, {
            items: [
              {capability_id: 'c1', kind: 'skill', publisher: 'p', display_name: '已发布技能', status: 'published'},
              {capability_id: 'c2', kind: 'skill', publisher: 'p', display_name: '草稿技能', status: 'draft'},
            ],
            total: 2,
          });
        }
        if (target === '/api/v1/admin/experts') {
          return jsonResponse(200, {
            items: [{expert_id: 'e1', display_name: '已发布专家', status: 'published'}],
            total: 1,
          });
        }
        if (target === '/api/v1/admin/channels') {
          return jsonResponse(200, [{id: 'ch1', status: 'active'}]);
        }
        if (target === '/api/v1/admin/plans') {
          return jsonResponse(200, [{plan_id: 'p1', status: 'active'}]);
        }
        if (target === '/api/v1/pricing') {
          return jsonResponse(200, {rate_version: 3, models: []});
        }
        if (target === '/api/v1/admin/reconcile/daily') {
          return jsonResponse(200, {healthy: true, violations: []});
        }
        if (target === '/api/v1/admin/reconcile/hourly') {
          return jsonResponse(200, {healthy: true, alerts: [], frozen_subjects: []});
        }
        if (target === '/api/v1/admin/reconcile/unpaired') {
          return jsonResponse(200, {items: [], total: 0});
        }
        return jsonResponse(404, {status: 404, detail: 'not found'});
      }),
    );
    renderOverview();
    await vi.waitFor(() => expect(screen.getByText('待办')).toBeInTheDocument());
    // 无越界端点（detail/探活/未知路径）
    const disallowed = calls.filter(call => !ALLOWED.has(call.url));
    expect(disallowed).toEqual([]);
    // 无 POST（探活为 POST 副作用；概览全 GET）
    expect(calls.every(call => call.method === 'GET')).toBe(true);
    // 元数据级：任何响应不含人设正文路径
    expect(calls.some(call => call.url.includes('/experts/e1'))).toBe(false);
    expect(calls.some(call => call.url.includes('/capabilities/c1'))).toBe(false);
  });

  it('草稿待办与差异待办钻取路径渲染', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target === '/api/v1/admin/capabilities') {
          return jsonResponse(200, {
            items: [{capability_id: 'c2', kind: 'skill', publisher: 'p', display_name: '草稿技能', status: 'draft'}],
            total: 1,
          });
        }
        if (target === '/api/v1/admin/reconcile/daily') {
          return jsonResponse(200, {healthy: false, violations: ['对账差异主体 acct/1']});
        }
        if (target === '/api/v1/admin/experts') {
          return jsonResponse(200, {items: [], total: 0});
        }
        if (target === '/api/v1/admin/channels') {
          return jsonResponse(200, []);
        }
        if (target === '/api/v1/admin/plans') {
          return jsonResponse(200, []);
        }
        if (target === '/api/v1/pricing') {
          return jsonResponse(200, {rate_version: 1, models: []});
        }
        if (target === '/api/v1/admin/reconcile/hourly') {
          return jsonResponse(200, {healthy: true, alerts: [], frozen_subjects: []});
        }
        return jsonResponse(200, {items: [], total: 0});
      }),
    );
    renderOverview();
    const draftTodo = await screen.findByText(/技能「草稿技能」待上传\/发布/);
    await userEvent.click(draftTodo);
    await vi.waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/ops/capability-market?tab=skills'),
    );
    expect(screen.getByText(/每日对账差异：对账差异主体 acct\/1/)).toBeInTheDocument();
  });
});
