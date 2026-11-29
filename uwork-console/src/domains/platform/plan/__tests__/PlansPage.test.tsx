import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {Plan} from '@/api/plan';
import PlansPage from '../PlansPage';

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json'},
  });
}

const PERSONAL_PLAN: Plan = {
  plan_id: 'pln1',
  code: 'personal-monthly',
  name: '个人月付',
  audience: 'personal',
  status: 'active',
  price: 29.9,
  currency: 'CNY',
  billing_cycle: 'monthly',
  credits_included: 3000,
  bonus_credits: 300,
  validity_days: 365,
  seat_count: null,
  config_version: 3,
};

const ORG_PLAN: Plan = {
  ...PERSONAL_PLAN,
  plan_id: 'pln-org',
  code: 'organization-5',
  name: '组织 5 席',
  audience: 'organization',
  price: 99,
  credits_included: 10000,
  seat_count: 5,
};

const TRIAL_PLAN: Plan = {
  ...PERSONAL_PLAN,
  plan_id: 'pln-trial',
  code: 'trial-default',
  name: '新用户体验',
  audience: 'trial',
  status: 'disabled',
  price: 0,
  billing_cycle: 'one_time',
  credits_included: 1000,
  bonus_credits: 0,
  validity_days: 30,
};

function renderPage(node: React.ReactElement) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, index: number) {
  const [, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('PlansPage', () => {
  it('套餐编辑桌面两列、在售开关通栏', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [PERSONAL_PLAN])));
    renderPage(<PlansPage />);
    await screen.findByText('个人月付');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));
    const name = await screen.findByLabelText('套餐名称');
    const price = screen.getByLabelText('价格');
    // Form.Item 自身 control 列也带 ant-col 类，须从表单项向上找栅格列
    expect(name.closest('.ant-form-item')?.closest('.ant-col-md-12')).toBeInTheDocument();
    expect(price.closest('.ant-form-item')?.closest('.ant-col-md-12')).toBeInTheDocument();
    expect(screen.getByLabelText('在售').closest('.ant-form-item')?.closest('.ant-col-md-24'))
      .toBeInTheDocument();
  });

  it('套餐编辑不出现版本号与限额键值', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [PERSONAL_PLAN])));
    renderPage(<PlansPage />);
    await screen.findByText('个人月付');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));

    expect(await screen.findByLabelText('套餐名称')).toBeInTheDocument();
    expect(screen.getByLabelText('价格')).toBeInTheDocument();
    expect(screen.getByLabelText('包含积分')).toBeInTheDocument();
    expect(screen.queryByLabelText('版本号')).not.toBeInTheDocument();
    expect(screen.queryByText(/limit_key/)).not.toBeInTheDocument();
    expect(screen.queryByText(/限额键值/)).not.toBeInTheDocument();
  });

  it('组织套餐编辑显示并保存固定席位', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? jsonResponse(200, {...ORG_PLAN, seat_count: 8, config_version: 4})
        : jsonResponse(200, [ORG_PLAN]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await userEvent.click(await screen.findByText('组织'));
    await screen.findByText('组织 5 席');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));

    const seats = await screen.findByLabelText('固定席位');
    expect(seats).toHaveValue('5');
    await userEvent.clear(seats);
    await userEvent.type(seats, '8');
    await userEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(requestBody(fetchMock, 1)).toMatchObject({
      expected_config_version: 3,
      seat_count: 8,
    });
  });

  it('体验筛选显示发放摘要，编辑只保留积分、有效期与在售状态', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('trial-metrics')
          ? jsonResponse(200, {active_lots: 42, granted_credits: 42000, granted_accounts: 42})
          : jsonResponse(200, [TRIAL_PLAN]),
      ),
    );
    renderPage(<PlansPage />);
    await userEvent.click(await screen.findByText('体验'));

    expect(await screen.findByText('发放中批次')).toBeInTheDocument();
    expect(screen.getByText('累计发放积分')).toBeInTheDocument();
    expect(screen.getByText('获发账号数')).toBeInTheDocument();
    await screen.findByText('新用户体验');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));

    expect(await screen.findByLabelText('包含积分')).toBeInTheDocument();
    expect(screen.getByLabelText('有效期（天）')).toBeInTheDocument();
    expect(screen.getByLabelText('在售')).toBeInTheDocument();
    expect(screen.getByText('新注册自动发放一次')).toBeInTheDocument();
    expect(screen.queryByLabelText('价格')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('计费周期')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('赠送积分')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('固定席位')).not.toBeInTheDocument();
  });

  it('编辑保存携带当前配置版本且不提交旧版本或限额字段', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? jsonResponse(200, {...PERSONAL_PLAN, price: 39.9, config_version: 4})
        : jsonResponse(200, [PERSONAL_PLAN]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await screen.findByText('个人月付');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));

    const price = await screen.findByLabelText('价格');
    await userEvent.clear(price);
    await userEvent.type(price, '39.9');
    await userEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const patchCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(patchCall[0]).toBe('/api/v1/admin/plans/pln1');
    expect(patchCall[1].method).toBe('PATCH');
    expect(requestBody(fetchMock, 1)).toMatchObject({
      expected_config_version: 3,
      price: 39.9,
      seat_count: null,
    });
    expect(requestBody(fetchMock, 1)).not.toHaveProperty('version');
    expect(requestBody(fetchMock, 1)).not.toHaveProperty('versions');
    expect(requestBody(fetchMock, 1)).not.toHaveProperty('limits');
  });

  it('配置冲突后刷新最新商品要素并等待重新确认', async () => {
    let reads = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(409, {
          status: 409,
          code: 'PLAN_CONFIG_CHANGED',
          detail: '套餐配置已变化',
        });
      }
      reads += 1;
      return jsonResponse(200, [
        reads === 1 ? PERSONAL_PLAN : {...PERSONAL_PLAN, price: 49.9, config_version: 4},
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await screen.findByText('个人月付');
    await userEvent.click(screen.getByRole('button', {name: /编\s*辑/}));
    await userEvent.click(await screen.findByRole('button', {name: /保\s*存/}));

    expect(await screen.findByText(/套餐配置已变化/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('价格')).toHaveValue('49.90'));
    expect(reads).toBeGreaterThanOrEqual(2);
  });

  it('下架走二次确认并携带当前配置版本', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? jsonResponse(200, {...PERSONAL_PLAN, status: 'disabled', config_version: 4})
        : jsonResponse(200, [PERSONAL_PLAN]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await screen.findByText('个人月付');
    await userEvent.click(screen.getByRole('button', {name: /下\s*架/}));

    expect(await screen.findByText(/二次确认：下架套餐 个人月付/)).toBeInTheDocument();
    expect(screen.getByText(/阻止新首购、升级与手动\/自动续费/)).toBeInTheDocument();
    expect(screen.getByText(/当前已付费周期、积分批次与账单不变/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(requestBody(fetchMock, 1)).toEqual({
      expected_config_version: 3,
      status: 'disabled',
    });
  });

  it('新建套餐默认下架且不提交内部 code', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'POST'
        ? jsonResponse(201, PERSONAL_PLAN)
        : jsonResponse(200, []),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<PlansPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建套餐'}));
    await userEvent.type(await screen.findByLabelText('套餐名称'), '新个人套餐');
    await userEvent.click(screen.getByRole('button', {name: /保\s*存/}));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const postIndex = fetchMock.mock.calls.findIndex(
      ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
    );
    const body = requestBody(fetchMock, postIndex);
    expect(body).toMatchObject({name: '新个人套餐', audience: 'personal', status: 'disabled'});
    expect(body).not.toHaveProperty('code');
  });
});
