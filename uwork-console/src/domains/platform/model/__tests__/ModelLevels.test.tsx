import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {App} from 'antd';
import {fireEvent, render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {afterEach, expect, it, vi} from 'vitest';
import ThinkingOverrideCell from '../ThinkingOverrideCell';
import ModelConfigDrawer from '../ModelConfigDrawer';
import type {AdminModel} from '@/api/model';

afterEach(() => vi.unstubAllGlobals());

function ok(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {'Content-Type': 'application/json'},
  });
}

const EXCHANGE_RATIO_INFO = {
  ratio: 1000,
  version: 1,
  updated_by: 'op-1',
  updated_at: '2026-12-22T00:00:00Z',
  affected: {
    models_to_republish: 0,
    models_pending_future: 0,
    derived_plans: 0,
    manual_plans: 0,
  },
};

function renderDrawer(model: AdminModel) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <App>
        <ModelConfigDrawer open model={model} onClose={() => {}} onSaved={() => {}} />
      </App>
    </QueryClientProvider>,
  );
}

function putCallOf(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls.find(
    ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
  ) as [string, RequestInit] | undefined;
  expect(call).toBeDefined();
  return call as [string, RequestInit];
}

it('思考档位覆盖单元格区分未提供与明确无档位，并支持清除回跟随预置', async () => {
  const onChange = vi.fn();
  const onFollowPreset = vi.fn();
  const {rerender} = render(
    <ThinkingOverrideCell modelId="m1" value={null} levelsSource="unknown" defaultLevel="high"
      hint={null} dirty={false} disabled={false} onChange={onChange} onFollowPreset={onFollowPreset} />,
  );
  expect(screen.getAllByText(/上游未提供/).length).toBeGreaterThan(0);
  expect(screen.getByText(/默认档 高/)).toBeInTheDocument();
  expect(screen.queryByRole('button', {name: '跟随预置'})).toBeNull();

  // 显式空数组＝明确无档位，与未提供（null）区分；长提示收入问号 Tooltip
  rerender(
    <ThinkingOverrideCell modelId="m1" value={[]} levelsSource="preset" defaultLevel={null}
      hint="官方文档仅点名基础名" dirty={false} disabled={false} onChange={onChange} onFollowPreset={onFollowPreset} />,
  );
  expect(screen.getAllByText(/明确无档位/).length).toBeGreaterThan(0);
  expect(screen.getByText(/默认档 —/)).toBeInTheDocument();
  await userEvent.hover(screen.getByLabelText('档位提示 m1'));
  expect(await screen.findByText('官方文档仅点名基础名')).toBeInTheDocument();

  // 运营覆盖时可清除回「跟随预置」
  rerender(
    <ThinkingOverrideCell modelId="m1" value={['high', 'max']} levelsSource="operator" defaultLevel="max"
      hint={null} dirty={false} disabled={false} onChange={onChange} onFollowPreset={onFollowPreset} />,
  );
  await userEvent.click(screen.getByRole('button', {name: '跟随预置'}));
  await waitFor(() => expect(onFollowPreset).toHaveBeenCalledTimes(1));
});

function adminModel(overrides: Partial<AdminModel> = {}): AdminModel {
  return {
    model_id: 'deepseek/deepseek-v4.1',
    label: 'Deepseek-V4.1',
    provider: 'deepseek',
    icon_url: null,
    state: 'ready',
    model_kind: 'chat',
    pricing_scheme: 'token_four_dim',
    is_available: true,
    default_level: 'high',
    default_level_override: null,
    rate_version: null,
    effective_from: null,
    effective_to: null,
    upcoming_effective_from: null,
    coefficient: null,
    exchange_ratio: null,
    min_charge_credits: null,
    input_uncached_credits_per_mtok: null,
    cache_read_credits_per_mtok: null,
    cache_write_credits_per_mtok: null,
    output_credits_per_mtok: null,
    thinking_output_credits_per_mtok: null,
    provider_price: null,
    display_name: null,
    channel_ids: ['ch1'],
    thinking_levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    ...overrides,
  };
}

it('模型配置默认档以覆盖层存储值为准，保存其他字段不回写快照生效值', async () => {
  const model = adminModel();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/v1/admin/exchange-ratio' && !init?.method
      ? ok(EXCHANGE_RATIO_INFO)
      : ok({...model, display_name: '运营名'}));
  vi.stubGlobal('fetch', fetchMock);
  renderDrawer(model);
  // 生效值 high 仅展示，表单绑定的是覆盖层存储值（空）
  expect(await screen.findByText(/当前生效：高/)).toBeInTheDocument();
  const nameInput = screen.getByLabelText('显示名称') as HTMLInputElement;
  fireEvent.change(nameInput, {target: {value: '运营名'}});
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await waitFor(() => expect(fetchMock.mock.calls.some(
    ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
  )).toBe(true));
  const call = putCallOf(fetchMock);
  expect(String(call[0])).toContain('/api/v1/admin/models/defaults?');
  expect(JSON.parse(String(call[1].body)).default_level).toBeNull();
});

it('模型配置默认档保存覆盖层已配置值时原样提交，且可清除', async () => {
  const model = adminModel({default_level: 'high', default_level_override: 'high'});
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/v1/admin/exchange-ratio' && !init?.method
      ? ok(EXCHANGE_RATIO_INFO)
      : ok(model));
  vi.stubGlobal('fetch', fetchMock);
  renderDrawer(model);
  expect(await screen.findByText(/当前生效：高/)).toBeInTheDocument();
  const combobox = screen.getByLabelText('默认思考档');
  await userEvent.click(combobox);
  // 选项含平台五档（中文显示）
  expect(await screen.findByTitle('极高')).toBeInTheDocument();
  await userEvent.keyboard('{Escape}');
  const clear = combobox.closest('.ant-select')?.querySelector('.ant-select-clear');
  expect(clear).not.toBeNull();
  fireEvent.mouseDown(clear!);
  fireEvent.click(clear!);
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await waitFor(() => expect(fetchMock.mock.calls.some(
    ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
  )).toBe(true));
  const call = putCallOf(fetchMock);
  expect(JSON.parse(String(call[1].body)).default_level).toBeNull();
});

it('默认档下拉按模型支持档位过滤，已存非法旧值给出提示与清除入口', async () => {
  const model = adminModel({
    thinking_levels: ['low', 'high'],
    default_level: 'max',
    default_level_override: 'max',
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === '/api/v1/admin/exchange-ratio' && !init?.method
      ? ok(EXCHANGE_RATIO_INFO)
      : ok(model));
  vi.stubGlobal('fetch', fetchMock);
  renderDrawer(model);
  expect(await screen.findByText(/已存默认档 最大 不属于模型支持档位（低\/高）/)).toBeInTheDocument();
  await userEvent.click(screen.getByLabelText('默认思考档'));
  expect(await screen.findByTitle('低')).toBeInTheDocument();
  expect(screen.getByTitle('高')).toBeInTheDocument();
  const optionTexts = [...document.querySelectorAll('.ant-select-item-option-content')].map(el => el.textContent);
  expect(optionTexts).toEqual(['低', '高']);
  await userEvent.click(screen.getByRole('button', {name: '清除默认档覆盖'}));
  await userEvent.click(screen.getByRole('button', {name: '保存'}));
  await waitFor(() => expect(fetchMock.mock.calls.some(
    ([, init]) => (init as RequestInit | undefined)?.method === 'PUT',
  )).toBe(true));
  const call = putCallOf(fetchMock);
  expect(JSON.parse(String(call[1].body)).default_level).toBeNull();
});
