import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import BillingSettingsPage from '../BillingSettingsPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

function renderPage() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <BillingSettingsPage />
    </QueryClientProvider>,
  );
}

function callsWithMethod(fetchMock: ReturnType<typeof vi.fn>, method: string) {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => (init?.method ?? 'GET') === method,
  );
}

function installApi(initial: unknown, updateResult: unknown) {
  let current = initial;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== '/api/v1/admin/exchange-ratio') {
      return jsonResponse(404, {detail: `unexpected ${String(input)}`});
    }
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as {ratio: number};
      const info = current as {version: number};
      current = {...info, ratio: body.ratio, version: info.version + 1};
      return jsonResponse(200, updateResult);
    }
    return jsonResponse(200, current);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const UNSET = {
  ratio: null,
  version: 0,
  updated_by: null,
  updated_at: null,
  affected: {
    models_to_republish: 0,
    models_pending_future: 0,
    derived_plans: 0,
    manual_plans: 0,
  },
};

const CURRENT = {
  ratio: 1000,
  version: 3,
  updated_by: 'op-2',
  updated_at: '2026-12-22T00:00:00Z',
  affected: {
    models_to_republish: 2,
    models_pending_future: 1,
    derived_plans: 4,
    manual_plans: 2,
  },
};

const UPDATE_RESULT = {
  ratio: 800,
  version: 4,
  updated_by: 'op-1',
  updated_at: '2026-12-22T01:00:00Z',
  models_republished: ['deepseek/a', 'deepseek/b'],
  models_skipped: [{model_id: 'deepseek/c', reason: 'pending_future_version'}],
  plans_rederived: 4,
  plans_manual_kept: 2,
};

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('BillingSettingsPage', () => {
  it('未设置态展示影响说明与未设置摘要', async () => {
    installApi(UNSET, UPDATE_RESULT);
    renderPage();

    expect(await screen.findByText('平台兑换比例未设置')).toBeInTheDocument();
    expect(
      screen.getByText('设置前无法发布模型平台价，也无法创建或编辑非体验套餐。'),
    ).toBeInTheDocument();
    expect(screen.getByText('当前兑换比例')).toBeInTheDocument();
    expect(screen.getAllByText('未设置').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText('兑换比例（1 元兑换积分，积分/元）')).toBeInTheDocument();
  });

  it('保存走二次确认展示影响面，提交后就地展示服务端重估报告', async () => {
    const fetchMock = installApi(CURRENT, UPDATE_RESULT);
    renderPage();

    expect(await screen.findByText('1 元 = 1000 积分')).toBeInTheDocument();
    expect(screen.getByText('v3')).toBeInTheDocument();
    expect(screen.getByText('op-2')).toBeInTheDocument();

    const input = screen.getByLabelText('兑换比例（1 元兑换积分，积分/元）');
    await waitFor(() => expect(input).toBeEnabled());
    await waitFor(() => expect(input).toHaveValue('1000'));
    await userEvent.clear(input);
    await userEvent.type(input, '800');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：更新平台兑换比例')).toBeInTheDocument();
    const modal = screen.getByRole('dialog');
    expect(within(modal).getByText('将重发 2 个模型的平台价版本')).toBeInTheDocument();
    expect(within(modal).getByText('1 个存在待生效版本的模型将跳过重估')).toBeInTheDocument();
    expect(within(modal).getByText('将重算 4 个派生态套餐的包含积分')).toBeInTheDocument();
    expect(within(modal).getByText('2 个手工优惠套餐保持不变')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(JSON.parse(String(callsWithMethod(fetchMock, 'PUT')[0][1].body))).toEqual({ratio: 800});

    expect(await screen.findByText('最近一次变更报告')).toBeInTheDocument();
    expect(
      screen.getByText('重发平台价模型 2 个：deepseek/a、deepseek/b'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('跳过模型 1 个：deepseek/c（存在更晚待生效版本）'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('重算派生态套餐 4 个；保留手工优惠套餐 2 个'),
    ).toBeInTheDocument();
    expect(await screen.findByText('1 元 = 800 积分')).toBeInTheDocument();
  });

  it('非正数与超精度输入被表单拦截，不发起保存请求', async () => {
    const fetchMock = installApi(CURRENT, UPDATE_RESULT);
    renderPage();
    const input = await screen.findByLabelText('兑换比例（1 元兑换积分，积分/元）');
    await waitFor(() => expect(input).toBeEnabled());
    await waitFor(() => expect(input).toHaveValue('1000'));

    await userEvent.clear(input);
    await userEvent.type(input, '0');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    expect(await screen.findByText('兑换比例必须为正数')).toBeInTheDocument();

    await userEvent.clear(input);
    await userEvent.type(input, '1.123456789');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    expect(await screen.findByText('最多 8 位小数（DECIMAL(18,8)）')).toBeInTheDocument();

    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
  });
});
