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

interface TestUsageProfile {
  input_weight: number | string;
  output_weight: number | string;
  cache_read_weight: number | string;
  cache_write_weight: number | string;
  version: number;
  updated_by: string | null;
  updated_at: string | null;
}

const USAGE_PROFILE_SEED: TestUsageProfile = {
  input_weight: '0.600000',
  output_weight: '0.400000',
  cache_read_weight: '0.000000',
  cache_write_weight: '0.000000',
  version: 1,
  updated_by: 'system-seed',
  updated_at: '2026-12-22T00:00:00Z',
};

function installApi(
  initial: unknown,
  updateResult: unknown,
  profileSeed: TestUsageProfile = USAGE_PROFILE_SEED,
) {
  let current = initial;
  let profile = profileSeed;
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/v1/admin/exchange-ratio') {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {ratio: number};
        const info = current as {version: number};
        current = {...info, ratio: body.ratio, version: info.version + 1};
        return jsonResponse(200, updateResult);
      }
      return jsonResponse(200, current);
    }
    if (url === '/api/v1/admin/usage-profile') {
      if (init?.method === 'PUT') {
        const {expected_version: _expectedVersion, ...weights} = JSON.parse(String(init.body)) as {
          input_weight: number;
          output_weight: number;
          cache_read_weight: number;
          cache_write_weight: number;
          expected_version: number;
        };
        profile = {
          ...weights,
          version: profile.version + 1,
          updated_by: 'op-1',
          updated_at: '2026-12-22T02:00:00Z',
        };
        return jsonResponse(200, profile);
      }
      return jsonResponse(200, profile);
    }
    return jsonResponse(404, {detail: `unexpected ${url}`});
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

  it('平台用量画像初始渲染 0.6/0.4/0/0，展示权重和、版本与说明', async () => {
    installApi(CURRENT, UPDATE_RESULT);
    renderPage();

    expect(await screen.findByRole('heading', {name: '平台用量画像', level: 3})).toBeInTheDocument();
    expect(
      screen.getByText(/仅用于计算客户端的相对消耗参考（比较用），不影响模型平台价、套餐积分与历史扣费/),
    ).toBeInTheDocument();
    const inputWeight = await screen.findByLabelText('输入');
    await waitFor(() => expect(inputWeight).toHaveValue('0.60'));
    expect(screen.getByLabelText('输出')).toHaveValue('0.40');
    expect(screen.getByLabelText('缓存读')).toHaveValue('0.00');
    expect(screen.getByLabelText('缓存写')).toHaveValue('0.00');
    expect(screen.getByText('权重和：1')).toBeInTheDocument();
    expect(screen.getByText('当前版本 v1 · 最近变更人 system-seed')).toBeInTheDocument();
  });

  it('画像数值为数字响应时同样回显', async () => {
    installApi(CURRENT, UPDATE_RESULT, {
      input_weight: 0.6,
      output_weight: 0.4,
      cache_read_weight: 0,
      cache_write_weight: 0,
      version: 2,
      updated_by: 'op-2',
      updated_at: '2026-12-22T03:00:00Z',
    });
    renderPage();

    const inputWeight = await screen.findByLabelText('输入');
    await waitFor(() => expect(inputWeight).toHaveValue('0.60'));
    expect(screen.getByLabelText('输出')).toHaveValue('0.40');
    expect(screen.getByText('权重和：1')).toBeInTheDocument();
    expect(screen.getByText('当前版本 v2 · 最近变更人 op-2')).toBeInTheDocument();
  });

  it('四组权重之和不为 1 时禁用保存画像并提示', async () => {
    const fetchMock = installApi(CURRENT, UPDATE_RESULT);
    renderPage();
    const outputWeight = await screen.findByLabelText('输出');
    await waitFor(() => expect(outputWeight).toHaveValue('0.40'));

    await userEvent.clear(outputWeight);
    await userEvent.type(outputWeight, '0.5');

    expect(await screen.findByText('四组权重之和须为 1')).toBeInTheDocument();
    expect(screen.getByText('权重和：1.1')).toBeInTheDocument();
    const saveButton = screen.getByRole('button', {name: '保存画像'});
    expect(saveButton).toBeDisabled();
    await userEvent.click(saveButton);
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
  });

  it('合法保存画像调用独立端点携带期望版本，保存后重新拉取回显新版本', async () => {
    const fetchMock = installApi(CURRENT, UPDATE_RESULT);
    renderPage();
    const inputWeight = await screen.findByLabelText('输入');
    const outputWeight = screen.getByLabelText('输出');
    await waitFor(() => expect(inputWeight).toHaveValue('0.60'));
    await waitFor(() => expect(outputWeight).toHaveValue('0.40'));

    await userEvent.clear(inputWeight);
    await userEvent.type(inputWeight, '0.5');
    await userEvent.clear(outputWeight);
    await userEvent.type(outputWeight, '0.5');
    await waitFor(() => expect(screen.getByText('权重和：1')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('请完整填写四组权重')).toBeNull());
    await waitFor(() => expect(screen.queryByText('四组权重之和须为 1')).toBeNull());

    const saveButton = screen.getByRole('button', {name: '保存画像'});
    expect(saveButton).toBeEnabled();
    await userEvent.click(saveButton);

    const profilePuts = callsWithMethod(fetchMock, 'PUT').filter(
      ([url]) => String(url) === '/api/v1/admin/usage-profile',
    );
    await waitFor(() => expect(profilePuts).toHaveLength(1));
    expect(JSON.parse(String(profilePuts[0][1].body))).toEqual({
      input_weight: 0.5,
      output_weight: 0.5,
      cache_read_weight: 0,
      cache_write_weight: 0,
      expected_version: 1,
    });

    expect(await screen.findByText('平台用量画像已更新')).toBeInTheDocument();
    expect(await screen.findByText('当前版本 v2 · 最近变更人 op-1')).toBeInTheDocument();
    const profileGets = (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
      ([url, init]) => String(url) === '/api/v1/admin/usage-profile' && (init?.method ?? 'GET') === 'GET',
    );
    expect(profileGets.length).toBeGreaterThanOrEqual(2);
  });

  it('保存画像不请求兑换比例或平台价，也不弹重估确认框', async () => {
    const fetchMock = installApi(CURRENT, UPDATE_RESULT);
    renderPage();
    const inputWeight = await screen.findByLabelText('输入');
    const outputWeight = screen.getByLabelText('输出');
    await waitFor(() => expect(inputWeight).toHaveValue('0.60'));
    await waitFor(() => expect(outputWeight).toHaveValue('0.40'));

    await userEvent.clear(inputWeight);
    await userEvent.type(inputWeight, '0.5');
    await userEvent.clear(outputWeight);
    await userEvent.type(outputWeight, '0.5');
    await waitFor(() => expect(screen.queryByText('请完整填写四组权重')).toBeNull());
    await waitFor(() => expect(screen.queryByText('四组权重之和须为 1')).toBeNull());
    await userEvent.click(screen.getByRole('button', {name: '保存画像'}));

    expect(await screen.findByText('平台用量画像已更新')).toBeInTheDocument();
    const puts = callsWithMethod(fetchMock, 'PUT');
    expect(puts.map(([url]) => String(url))).toEqual(['/api/v1/admin/usage-profile']);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/v1/admin/model-prices'))).toBe(false);
    expect(screen.queryByText('二次确认：更新平台兑换比例')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
