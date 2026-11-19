// US-PLT-16 界面：三口径分组、frozen 恢复二次确认（旧轮不复活说明）、正向调整影响面。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import ReconcilePage from '../ReconcilePage';
import SubjectActions from '../SubjectActions';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function renderPage(node: React.ReactElement) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('ReconcilePage', () => {
  it('三口径分组渲染：每日恒等/每小时差异/未配对清单', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.includes('reconcile/daily')) {
          return jsonResponse(200, {healthy: true, violations: [], note: '每日恒等式说明'});
        }
        if (target.includes('reconcile/hourly')) {
          return jsonResponse(200, {
            healthy: false,
            alerts: ['usage 不配对差异>0.5%：account/acc1'],
            frozen_subjects: [{owner_type: 'account', owner_id: 'acc1', version: 3}],
          });
        }
        return jsonResponse(200, {
          items: [
            {
              request_id: 'req-1',
              reply_id: 'reply-1',
              owner_type: 'account',
              owner_id: 'acc1',
              model_id: 'model-a',
              created_at: '2026-11-20T00:00:00Z',
            },
          ],
          total: 1,
        });
      }),
    );
    renderPage(<ReconcilePage />);
    expect(screen.getByRole('tab', {name: /每日恒等/})).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: /每小时差异/})).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: /未配对清单/})).toBeInTheDocument();
    // 每小时页签：frozen 主体与恢复入口
    await userEvent.click(screen.getByRole('tab', {name: /每小时差异/}));
    await waitFor(() => expect(screen.getByText('account/acc1')).toBeInTheDocument());
    expect(screen.getByText('恢复消费')).toBeInTheDocument();
    // 未配对页签
    await userEvent.click(screen.getByRole('tab', {name: /未配对清单/}));
    await waitFor(() => expect(screen.getByText('reply-1')).toBeInTheDocument());
  });
});

describe('SubjectActions', () => {
  it('frozen 恢复二次确认含「旧轮不复活」与「不因充值自动恢复」说明', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {reactivated: true}));
    vi.stubGlobal('fetch', fetchMock);
    render(<SubjectActions ownerType="account" ownerId="acc1" onChanged={() => {}} />);
    await userEvent.click(screen.getByText('恢复消费'));
    expect(screen.getByText(/二次确认：恢复主体 account\/acc1/)).toBeInTheDocument();
    expect(screen.getByText(/已停止的旧轮不复活/)).toBeInTheDocument();
    expect(screen.getByText(/不因充值自动恢复/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/billing/subjects/account/acc1/reactivate',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });

  it('正向调整表单：仅正向校验＋compensation/adjust 影响面呈现', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {lot_id: 'lot9', credits: 25}));
    vi.stubGlobal('fetch', fetchMock);
    render(<SubjectActions ownerType="account" ownerId="acc1" onChanged={() => {}} />);
    await userEvent.click(screen.getByRole('button', {name: '正向调整'}));
    await userEvent.type(await screen.findByLabelText(/调整积分/), '25');
    await userEvent.click(screen.getByRole('button', {name: /追加调整（二次确认）/}));
    expect(await screen.findByText(/二次确认：正向调整 25 积分/)).toBeInTheDocument();
    expect(screen.getByText(/source=compensation/)).toBeInTheDocument();
    expect(screen.getAllByText(/不改历史流水/).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/billing/adjustments',
        expect.objectContaining({method: 'POST'}),
      ),
    );
  });
});
