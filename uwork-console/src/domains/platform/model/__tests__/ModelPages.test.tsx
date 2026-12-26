import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AdminModel} from '@/api/model';
import ChannelsPage from '../ChannelsPage';
import ModelPicker from '../ModelPicker';
import ModelsPage from '../ModelsPage';
import {CANDIDATE_LIST_HEIGHT, CHANNEL_CONTENT_WIDTH} from '../channelLayout';
import {
  buildModelPriceInput,
  buildProviderPriceInput,
  derivePlatformPreview,
  platformPriceInitialValues,
  providerPriceInitialValues,
} from '../ModelPriceForm';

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

async function openCreateFromEmpty() {
  const description = await screen.findByText('暂无模型渠道');
  const empty = description.closest('.ant-empty') as HTMLElement;
  await userEvent.click(within(empty).getByRole('button', {name: '新建模型渠道'}));
}

async function chooseChannelMenu(action: string) {
  await userEvent.click(screen.getByRole('button', {name: '更多操作'}));
  await userEvent.click(await screen.findByText(action));
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

const deepseekPreset = {
  provider: 'deepseek',
  label: 'DeepSeek',
  icon_url: 'https://cloud.test/model-icons/deepseek.svg',
};

function channelFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ch1',
    name: '主渠道',
    provider: 'deepseek',
    provider_label: 'DeepSeek',
    icon_url: 'https://cloud.test/model-icons/deepseek.svg',
    base_url: 'https://api.deepseek.com/v1',
    model_catalog: [{model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'}],
    model_count: 1,
    custom_base_url: null,
    custom_protocol: null,
    status: 'active',
    api_key_configured: true,
    last_probe_at: '2026-11-20T00:00:00Z',
    last_probe_ok: true,
    last_probe_http_status: 200,
    last_probe_latency_ms: 42,
    updated_at: '2026-11-20T00:00:00Z',
    ...overrides,
  };
}

function customChannelFixture(overrides: Record<string, unknown> = {}) {
  return channelFixture({
    name: '私有模型渠道',
    provider: 'company-private',
    provider_label: '自定义',
    base_url: 'https://private.example/v1',
    custom_base_url: 'https://private.example/v1',
    custom_protocol: 'anthropic',
    model_catalog: [{model_id: 'company-model', upstream_model_id: 'vendor-model'}],
    model_count: 1,
    ...overrides,
  });
}

function adminModelFixture(overrides: Partial<AdminModel> = {}): AdminModel {
  return {
    model_id: 'existing-model',
    label: '现有模型',
    provider: 'deepseek',
    icon_url: 'https://cloud.test/model-icons/deepseek.svg',
    state: 'ready',
    is_available: true,
    model_purpose: 'chat',
    billing_profile: 'chat_token',
    dimension_options: [],
    dimension_default: null,
    effective_dimension: null,
    descriptor_source: 'registry',
    price_type_bindings: {},
    default_level: 'medium',
    default_level_override: null,
    thinking_levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    rate_version: 1,
    effective_from: '2026-11-01T00:00:00Z',
    effective_to: null,
    upcoming_effective_from: null,
    coefficient: 1,
    exchange_ratio: 1000,
    min_charge_credits: 0,
    input_uncached_credits_per_mtok: 1000,
    cache_read_credits_per_mtok: 100,
    cache_write_credits_per_mtok: 1200,
    output_credits_per_mtok: 2000,
    thinking_output_credits_per_mtok: null,
    provider_price: {
      rate_version: 1,
      currency: 'USD',
      price_unit: '每百万 tokens',
      billing_profile: 'chat_token',
      input_uncached_state: 'priced',
      input_uncached_price: 1,
      cache_read_state: 'priced',
      cache_read_price: 0.1,
      cache_write_state: 'priced',
      cache_write_price: 1.2,
      output_state: 'priced',
      output_price: 2,
      thinking_output_price: null,
      tiers: [],
      time_bands: [],
    },
    display_name: null,
    channel_ids: [],
    ...overrides,
  };
}

function requestBody(call: [string, RequestInit]): Record<string, unknown> {
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

function callsWithMethod(
  fetchMock: ReturnType<typeof vi.fn>,
  method: string,
): Array<[string, RequestInit]> {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === method,
  );
}

async function createPresetChannel(
  fetchMock: ReturnType<typeof vi.fn>,
  options: {testConnection?: boolean} = {},
) {
  const rendered = renderPage(<ChannelsPage />);
  await openCreateFromEmpty();
  await userEvent.click(await screen.findByText('DeepSeek'));
  await userEvent.click(screen.getByRole('button', {name: '下一步'}));
  await userEvent.type(screen.getByLabelText('渠道名称'), 'DeepSeek 生产');
  await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-only');
  if (options.testConnection !== false) {
    await userEvent.click(screen.getByRole('button', {name: '测试连接'}));
    await screen.findByText('连接测试通过');
  }
  await userEvent.click(screen.getByRole('button', {name: '创建并添加模型'}));
  await screen.findByRole('button', {name: '完成'});
  return rendered;
}

describe('ChannelsPage（US-PLT-05）', {timeout: 60_000}, () => {
  it('渠道卡片与供应商选择展示品牌图标', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
      if (String(url).endsWith('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      return jsonResponse(200, [channelFixture()]);
    }));
    renderPage(<ChannelsPage />);

    const channelName = await screen.findByText('主渠道');
    const card = channelName.closest('.ant-card') as HTMLElement;
    const cardHead = card.querySelector('.ant-card-head') as HTMLElement;
    expect(cardHead).toHaveTextContent('主渠道');
    expect(within(cardHead).getByText('DeepSeek')).toBeInTheDocument();
    expect(card.querySelector('.model-icon')).toHaveAttribute('data-size', '40');
    expect(card.querySelector('img')).toHaveAttribute(
      'src',
      'https://cloud.test/model-icons/deepseek.svg',
    );
    await userEvent.click(await screen.findByRole('button', {name: '新建模型渠道'}));
    const drawer = screen.getByRole('dialog', {name: '新建模型渠道'});
    const providerName = await within(drawer).findByText('DeepSeek');
    expect(providerName.closest('.ant-card')?.querySelector('img')).toHaveAttribute(
      'src',
      'https://cloud.test/model-icons/deepseek.svg',
    );
  });

  it('卡片显示业务状态、模型数量和最近检查，零模型标记待完善', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [
          channelFixture(),
          channelFixture({
            id: 'ch2',
            name: '待完善渠道',
            model_catalog: [],
            model_count: 0,
            last_probe_at: null,
            last_probe_ok: null,
            last_probe_http_status: null,
            last_probe_latency_ms: null,
          }),
        ]),
      ),
    );
    renderPage(<ChannelsPage />);

    expect(await screen.findByText('主渠道')).toBeInTheDocument();
    expect(screen.getAllByText('DeepSeek')).toHaveLength(2);
    expect(screen.getAllByText('已配置')).toHaveLength(2);
    expect(screen.getAllByText('凭证')).toHaveLength(2);
    expect(screen.getAllByText('模型')).toHaveLength(2);
    expect(screen.getAllByText('连接')).toHaveLength(2);
    expect(screen.getByText('1 个')).toBeInTheDocument();
    expect(screen.getByText('连接正常')).toBeInTheDocument();
    expect(screen.getByText('未检查')).toBeInTheDocument();
    expect(screen.getByText('待完善')).toBeInTheDocument();
    expect(screen.queryByText('模型数量')).not.toBeInTheDocument();
    expect(screen.queryByText(/HTTP/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ms/)).not.toBeInTheDocument();
    expect(screen.queryByText('API 密钥')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: '编辑渠道'})).toHaveLength(2);
    expect(screen.getAllByRole('button', {name: '更多操作'})).toHaveLength(2);
    expect(screen.queryByRole('button', {name: /管\s*理/})).not.toBeInTheDocument();
    expect(screen.queryByText(/优先级|权重|重试策略|参数映射/)).not.toBeInTheDocument();
  });

  it('渠道名已含供应商时不重复显示供应商，也不露协议信息', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [
      channelFixture({name: '远想百炼', provider_label: '百炼（OpenAI 兼容模式）'}),
    ])));
    renderPage(<ChannelsPage />);

    expect(await screen.findByText('远想百炼')).toBeInTheDocument();
    expect(screen.queryByText('百炼')).not.toBeInTheDocument();
    expect(screen.queryByText(/OpenAI 兼容模式/)).not.toBeInTheDocument();
  });

  it('空状态只提供新建模型渠道动作', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [])));
    renderPage(<ChannelsPage />);

    const description = await screen.findByText('暂无模型渠道');
    const empty = description.closest('.ant-empty') as HTMLElement;
    expect(within(empty).getByRole('button', {name: '新建模型渠道'})).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: '新建模型渠道'})).toHaveLength(1);
  });

  it('未知供应商图标回退且卡片仍保留固定尺寸图标容器', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [channelFixture({
      provider: 'unknown-provider',
      provider_label: '未知供应商',
      icon_url: null,
    })])));
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');

    const card = screen.getByText('主渠道').closest('.ant-card') as HTMLElement;
    expect(card.querySelector('.model-icon')).toHaveAttribute('data-size', '40');
    expect(card.querySelector('img')).toBeNull();
    expect(container.querySelector('.model-icon .anticon')).not.toBeNull();
  });

  it('预设渠道新建只填名称和密钥，提交体不含技术字段', async () => {
    let preflightBody: Record<string, unknown> | undefined;
    let createBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (target.endsWith('/preflight')) {
        preflightBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse(200, {
          ok: true,
          http_status: 200,
          latency_ms: 20,
          checked_at: '2026-11-25T00:00:00Z',
        });
      }
      if (target === '/api/v1/admin/channels' && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(
          200,
          channelFixture({name: 'DeepSeek 生产', model_catalog: [], model_count: 0}),
        );
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = await createPresetChannel(fetchMock);

    expect(preflightBody).toEqual({provider: 'deepseek', api_key: 'sk-create-only'});
    expect(createBody).toEqual({
      name: 'DeepSeek 生产',
      provider: 'deepseek',
      api_key: 'sk-create-only',
    });
    expect(screen.getByRole('dialog', {name: '添加渠道模型'})).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
    expect(container.innerHTML).not.toContain('sk-create-only');
  });

  it('自定义渠道提交供应商标识、地址和协议', async () => {
    let createBody: Record<string, unknown> | undefined;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (target === '/api/v1/admin/channels' && init?.method === 'POST') {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(200, customChannelFixture({model_catalog: [], model_count: 0}));
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await openCreateFromEmpty();
    await userEvent.click(await screen.findByText('自定义渠道'));
    await userEvent.click(screen.getByRole('button', {name: '下一步'}));
    await userEvent.type(screen.getByLabelText('渠道名称'), '私有模型渠道');
    await userEvent.type(screen.getByLabelText('供应商标识'), 'company-private');
    await userEvent.type(screen.getByLabelText('API 地址'), 'https://private.example/v1');
    await userEvent.click(screen.getByLabelText('连接协议'));
    await userEvent.click(await screen.findByText('Anthropic'));
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-custom-only');
    await userEvent.click(screen.getByRole('button', {name: '创建并添加模型'}));

    await screen.findByRole('button', {name: '完成'});
    expect(createBody).toEqual({
      name: '私有模型渠道',
      provider: 'company-private',
      api_key: 'sk-custom-only',
      custom_base_url: 'https://private.example/v1',
      custom_protocol: 'anthropic',
    });
  });

  it('预检失败停留在连接步骤且不创建渠道或展示原始异常', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (target.endsWith('/preflight')) {
        return jsonResponse(503, {
          status: 503,
          code: 'GATEWAY_CHANNEL_UNAVAILABLE',
          detail: 'raw upstream response: api_key=sk-preflight-secret',
          trace_id: 'trace-preflight-503',
        });
      }
      if (init?.method === 'POST') {
        throw new Error('预检失败后不得创建渠道');
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await openCreateFromEmpty();
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.click(screen.getByRole('button', {name: '下一步'}));
    await userEvent.type(screen.getByLabelText('渠道名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-preflight-input');
    await userEvent.click(screen.getByRole('button', {name: '测试连接'}));

    expect(
      await screen.findByText(/连接测试失败，请检查密钥或地址后重试.*trace-preflight-503/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('渠道名称')).toBeVisible();
    expect(screen.getByLabelText('API 密钥')).toHaveValue('sk-preflight-input');
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1);
    expect(container.textContent).not.toContain('sk-preflight-secret');
    expect(container.textContent).not.toContain('raw upstream response');
  });

  it('跳过界面预检直接创建时由服务端复检并停留在连接步骤', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (target === '/api/v1/admin/channels' && init?.method === 'POST') {
        return jsonResponse(400, {
          status: 400,
          code: 'CHANNEL_PREFLIGHT_FAILED',
          detail: '连接预检失败：上游拒绝认证',
          trace_id: 'trace-create-recheck',
        });
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await openCreateFromEmpty();
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.click(screen.getByRole('button', {name: '下一步'}));
    await userEvent.type(screen.getByLabelText('渠道名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-only');
    await userEvent.click(screen.getByRole('button', {name: '创建并添加模型'}));

    expect(
      await screen.findByText(/连接预检失败：上游拒绝认证.*trace-create-recheck/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('渠道名称')).toBeVisible();
    expect(screen.queryByRole('button', {name: '完成'})).not.toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1);
  });

  it('创建后中途关闭仍保留渠道并标记待完善', async () => {
    let created = false;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (target.endsWith('/preflight')) {
        return jsonResponse(200, {
          ok: true,
          http_status: 200,
          latency_ms: 20,
          checked_at: '2026-11-25T00:00:00Z',
        });
      }
      if (target === '/api/v1/admin/channels' && init?.method === 'POST') {
        created = true;
        return jsonResponse(
          200,
          channelFixture({name: 'DeepSeek 生产', model_catalog: [], model_count: 0}),
        );
      }
      return jsonResponse(
        200,
        created
          ? [channelFixture({name: 'DeepSeek 生产', model_catalog: [], model_count: 0})]
          : [],
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    await createPresetChannel(fetchMock);
    await userEvent.click(screen.getByRole('button', {name: '完成'}));

    expect(await screen.findByText('DeepSeek 生产')).toBeInTheDocument();
    expect(screen.getByText('待完善')).toBeInTheDocument();
  });

  it('编辑摘要使用自定义地址、协议和模型目录且密钥不回显', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, [customChannelFixture()])),
    );
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('私有模型渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));

    expect(await screen.findByText('管理渠道 · 私有模型渠道')).toBeInTheDocument();
    expect(screen.getByText('https://private.example/v1')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(await screen.findByText('vendor-model')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', {name: '平台模型 ID'})).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain('sk-live');
  });

  it('编辑连接只提交重命名与新密钥，保存后清空密钥输入', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channelFixture({name: '主渠道（新）'}));
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '编辑连接'}));
    await userEvent.clear(screen.getByLabelText('渠道名称'));
    await userEvent.type(screen.getByLabelText('渠道名称'), '主渠道（新）');
    await userEvent.type(
      screen.getByLabelText('API 密钥（留空则不变更）'),
      'sk-rotate-only',
    );
    await userEvent.click(screen.getByRole('button', {name: '保存连接变更'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({
      name: '主渠道（新）',
      api_key: 'sk-rotate-only',
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', {name: '编辑连接'})).not.toBeInTheDocument(),
    );
    expect(container.innerHTML).not.toContain('sk-rotate-only');
  });

  it('自定义地址变化未提供新密钥时阻止保存', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [customChannelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('私有模型渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '编辑连接'}));
    await userEvent.clear(screen.getByLabelText('API 地址'));
    await userEvent.type(screen.getByLabelText('API 地址'), 'https://new-origin.example/v1');
    await userEvent.click(screen.getByRole('button', {name: '保存连接变更'}));

    expect(
      await screen.findByText('修改 API 地址必须重新输入 API 密钥'),
    ).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
  });

  it('自定义地址与协议变更只提交新连接字段和新密钥', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(
          200,
          customChannelFixture({
            custom_base_url: 'https://new-origin.example/v1',
            custom_protocol: 'openai',
          }),
        );
      }
      return jsonResponse(200, [customChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('私有模型渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '编辑连接'}));
    await userEvent.clear(screen.getByLabelText('API 地址'));
    await userEvent.type(screen.getByLabelText('API 地址'), 'https://new-origin.example/v1');
    await userEvent.click(screen.getByLabelText('连接协议'));
    await userEvent.click(await screen.findByText('OpenAI 兼容'));
    await userEvent.type(
      screen.getByLabelText('API 密钥（留空则不变更）'),
      'sk-new-origin-only',
    );
    await userEvent.click(screen.getByRole('button', {name: '保存连接变更'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({
      custom_base_url: 'https://new-origin.example/v1',
      custom_protocol: 'openai',
      api_key: 'sk-new-origin-only',
    });
  });

  it('上游模型 ID 可编辑且请求不包含平台模型 ID（保存按钮提交）', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(
          200,
          channelFixture({
            model_catalog: [
              {model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat-v2'},
            ],
          }),
        );
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    const upstreamCell = await screen.findByText('deepseek-chat');
    expect(upstreamCell).toBeInTheDocument();
    await userEvent.click(upstreamCell);
    const upstreamInput = await screen.findByLabelText('上游模型 ID deepseek-chat');
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'deepseek-chat-v2');
    // 编辑即草稿：未点保存前不发请求
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
    expect(screen.getByRole('button', {name: '保存修改'})).toBeEnabled();
    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=deepseek-chat');
    expect(requestBody([target, init])).toEqual({upstream_model_id: 'deepseek-chat-v2'});
    expect(await screen.findByText('deepseek-chat-v2')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', {name: '平台模型 ID'})).not.toBeInTheDocument();
  });

  it('能力标签可多选标注且只提交 capabilities', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(
          200,
          channelFixture({
            model_catalog: [{
              model_id: 'deepseek-chat',
              upstream_model_id: 'deepseek-chat',
              capabilities: ['text', 'thinking'],
            }],
          }),
        );
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    const editRow = await screen.findByRole('row', {name: /deepseek-chat/});
    await userEvent.click(within(editRow).getAllByRole('cell')[1]);
    await userEvent.click(await screen.findByLabelText('能力 deepseek-chat'));
    await userEvent.click(await screen.findByText('深度思考'));
    // 多选不再因保存/刷新被禁用关闭：可连续选择第二项
    await userEvent.click(await screen.findByText('视觉理解'));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=deepseek-chat');
    expect(requestBody([target, init])).toEqual({capabilities: ['thinking', 'vision']});
    const addedRow = screen.getByRole('row', {name: /deepseek-chat/});
    expect(await within(addedRow).findByText('文本模型、深度思考')).toBeInTheDocument();
  });

  it('渠道已添加模型表向量维度列未补齐告警，行内编辑并入保存修改草稿', async () => {
    const modelId = 'dashscope/text-embedding-v4';
    const snapshot = adminModelFixture({
      model_id: modelId,
      label: 'Text Embedding V4',
      provider: 'dashscope',
      capabilities: ['embedding'],
      embedding_dimensions: null,
      field_sources: {embedding_dimensions: 'unknown'},
      state: 'embedding_dimension_incomplete',
    });
    const channel = channelFixture({
      provider: 'dashscope',
      provider_label: '百炼',
      model_catalog: [{
        model_id: modelId,
        upstream_model_id: 'text-embedding-v4',
        capabilities: ['embedding'],
      }],
      model_count: 1,
    });
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, [snapshot]);
      }
      if (target === '/api/v1/admin/channels' && (!init?.method || init.method === 'GET')) {
        return jsonResponse(200, [channel]);
      }
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channel);
      }
      return jsonResponse(404, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));

    const row = await screen.findByRole('row', {name: /text-embedding-v4/});
    expect(within(row).getByText('未补齐')).toBeInTheDocument();
    await userEvent.click(within(row).getAllByRole('cell')[4]);
    const input = await screen.findByLabelText(`向量维度 ${modelId}`);
    fireEvent.change(input, {target: {value: '1024'}});
    await waitFor(() => expect(screen.getByRole('button', {name: '保存修改'})).toBeEnabled());
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe(`/api/v1/admin/channels/ch1/models?model_id=${encodeURIComponent(modelId)}`);
    expect(requestBody([target, init])).toEqual({embedding_dimensions: 1024});
  });

  it('移除渠道模型调用单条删除接口且不提交整表 PATCH', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return new Response(null, {status: 204});
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    expect(await screen.findByRole('row', {name: /deepseek-chat/})).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));
    expect(await screen.findAllByText('移除模型 deepseek-chat？')).not.toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '移除'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1/models?model_id=deepseek-chat',
        expect.objectContaining({method: 'DELETE'}),
      ),
    );
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
    expect(await screen.findByText('尚未添加渠道模型')).toBeInTheDocument();
  });

  it.each([
    ['MiniMax/MiniMax-M4', 'MiniMax%2FMiniMax-M4'],
    ['dashscope/MiniMax/MiniMax-M4', 'dashscope%2FMiniMax%2FMiniMax-M4'],
  ])('含斜杠的平台模型 ID「%s」改上游 ID 与移除都按完整 ID 寻址', async (modelId, encoded) => {
    let catalog = [{model_id: modelId, upstream_model_id: `up-${modelId}`}];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        const body = requestBody([String(url), init]) as {upstream_model_id: string};
        catalog = [{model_id: modelId, upstream_model_id: body.upstream_model_id}];
        return jsonResponse(200, channelFixture({model_catalog: catalog}));
      }
      if (init?.method === 'DELETE') {
        catalog = [];
        return jsonResponse(200, {
          channel_id: 'ch1',
          model_id: modelId,
          remaining_models: 0,
          routing_enabled: false,
        });
      }
      return jsonResponse(200, [channelFixture({model_catalog: catalog, model_count: catalog.length})]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));

    await userEvent.click(await screen.findByText(`up-${modelId}`));
    const upstreamInput = await screen.findByLabelText(`上游模型 ID ${modelId}`);
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'upstream-renamed');
    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe(`/api/v1/admin/channels/ch1/models?model_id=${encoded}`);
    expect(requestBody([target, init])).toEqual({upstream_model_id: 'upstream-renamed'});
    expect(await screen.findByText('upstream-renamed')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: `移除模型 ${modelId}`}));
    await userEvent.click(await screen.findByRole('button', {name: '移除'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'DELETE')).toHaveLength(1));
    expect(callsWithMethod(fetchMock, 'DELETE')[0][0]).toBe(
      `/api/v1/admin/channels/ch1/models?model_id=${encoded}`,
    );
    expect(await screen.findByText('尚未添加渠道模型')).toBeInTheDocument();
  });

  it('上游模型 ID 修改失败恢复已保存值并展示 detail、code 与 trace_id', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(400, {
          status: 400,
          code: 'GATEWAY_PARAM_REJECTED',
          detail: 'upstream_model_id 必须为非空字符串',
          trace_id: 'trace-upstream-400',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByText('deepseek-chat'));
    const upstreamInput = await screen.findByLabelText('上游模型 ID deepseek-chat');
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'deepseek-chat-v2');
    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));

    expect(
      await screen.findByText(
        'upstream_model_id 必须为非空字符串（GATEWAY_PARAM_REJECTED，trace_id: trace-upstream-400）',
      ),
    ).toBeInTheDocument();
    expect(upstreamInput).toHaveValue('deepseek-chat');
    expect(upstreamInput).toBeEnabled();
  });

  it('能力标签修改失败不残留已选标签并展示失败原因', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(404, {
          status: 404,
          code: 'GATEWAY_MODEL_NOT_FOUND',
          detail: '渠道模型不存在：deepseek-chat',
          trace_id: 'trace-capability-404',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    const editRow = await screen.findByRole('row', {name: /deepseek-chat/});
    await userEvent.click(within(editRow).getAllByRole('cell')[1]);
    await userEvent.click(await screen.findByLabelText('能力 deepseek-chat'));
    await userEvent.click(await screen.findByText('深度思考'));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', {name: '保存修改'}));

    expect(
      await screen.findByText(
        '渠道模型不存在：deepseek-chat（GATEWAY_MODEL_NOT_FOUND，trace_id: trace-capability-404）',
      ),
    ).toBeInTheDocument();
    const addedRow = screen.getByRole('row', {name: /deepseek-chat/});
    expect(within(addedRow).queryByText('深度思考')).not.toBeInTheDocument();
    expect(within(addedRow).getByLabelText('能力 deepseek-chat')).toBeEnabled();
  });

  it('移除失败展示标准错误体的 detail、code 与 trace_id 且保留模型行', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return jsonResponse(404, {
          status: 404,
          code: 'GATEWAY_MODEL_NOT_FOUND',
          detail: '渠道模型不存在：deepseek-chat',
          trace_id: 'trace-remove-404',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除'}));

    expect(
      await screen.findByText(
        '渠道模型不存在：deepseek-chat（GATEWAY_MODEL_NOT_FOUND，trace_id: trace-remove-404）',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('row', {name: /deepseek-chat/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '移除模型 deepseek-chat'})).toBeEnabled();
    expect(screen.queryByText('尚未添加渠道模型')).not.toBeInTheDocument();
  });

  it('移除返回标准错误体的 5xx 时只展示固定提示与 code、trace_id，不追加 HTTP 状态码', async () => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? jsonResponse(500, {
            status: 500,
            code: 'INTERNAL_ERROR',
            detail: 'raw runtime detail',
            trace_id: 'trace-remove-500',
          })
        : jsonResponse(200, [channelFixture()]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除'}));

    expect(
      await screen.findByText(
        '渠道模型移除失败，请稍后重试（INTERNAL_ERROR，trace_id: trace-remove-500）',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/HTTP 500/)).not.toBeInTheDocument();
    expect(screen.queryByText(/raw runtime detail/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: '移除模型 deepseek-chat'})).toBeEnabled();
  });

  it.each([
    [
      'HTML 错误页',
      () =>
        new Response('<html><body>Bad Request</body></html>', {
          status: 400,
          headers: {'Content-Type': 'text/html'},
        }),
    ],
    ['空错误体', () => new Response(null, {status: 400})],
    [
      '框架默认错误 JSON',
      () =>
        jsonResponse(400, {
          timestamp: '2026-12-19T00:00:00Z',
          status: 400,
          error: 'Bad Request',
          path: '/api/v1/admin/channels/ch1/models',
        }),
    ],
  ])('移除返回%s时显示 HTTP 400 并保留模型行', async (_label, respond) => {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'DELETE' ? respond() : jsonResponse(200, [channelFixture()]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除'}));

    expect(await screen.findByText('渠道模型移除失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByRole('row', {name: /deepseek-chat/})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '移除模型 deepseek-chat'})).toBeEnabled();
    expect(screen.queryByText('尚未添加渠道模型')).not.toBeInTheDocument();
  });

  it('卡片可停用与启用渠道且只提交状态', async () => {
    let status = 'active';
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        status = status === 'active' ? 'disabled' : 'active';
        return jsonResponse(200, channelFixture({status}));
      }
      return jsonResponse(200, [channelFixture({status})]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await chooseChannelMenu('停用');

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({status: 'disabled'});
    expect(await screen.findByText('已停用')).toBeInTheDocument();
    await chooseChannelMenu('启用');
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(2));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[1])).toEqual({status: 'active'});
    expect(await screen.findByText('已启用')).toBeInTheDocument();
  });

  it('检测连接更新卡片结果且不显示 HTTP 与耗时', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('/probe')) {
        return jsonResponse(200, {
          ok: true,
          http_status: 200,
          latency_ms: 55,
          checked_at: '2026-11-25T01:23:45Z',
        });
      }
      return jsonResponse(200, [channelFixture({
        last_probe_ok: false,
        last_probe_http_status: 503,
        last_probe_latency_ms: 300,
      })]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    expect(screen.getByText('连接异常')).toBeInTheDocument();
    await chooseChannelMenu('检测连接');

    expect(await screen.findByText('连接正常')).toBeInTheDocument();
    expect(screen.queryByText(/HTTP/)).not.toBeInTheDocument();
    expect(screen.queryByText(/55 ms/)).not.toBeInTheDocument();
  });
});

describe('ModelPicker 与渠道模型接线（US-PLT-05）', {timeout: 60_000}, () => {
  it('候选展示快照标签与窗口，未提供不等于不支持', async () => {
    renderPage(<ModelPicker channelId="ch1" provider="dashscope" candidates={[
      {upstream_model_id: 'known', already_added: false, capabilities: ['thinking', 'vision'], context_window: 1000000, max_output_tokens: 131072},
      {upstream_model_id: 'unknown', already_added: false, capabilities: null, context_window: null, max_output_tokens: null},
      {upstream_model_id: 'plain', already_added: false, capabilities: [], context_window: 64000, max_output_tokens: 4000},
    ]} />);
    const known = (await screen.findByText('known')).closest('tr') as HTMLElement;
    expect(within(known).getByText('深度思考、视觉理解')).toBeInTheDocument();
    expect(within(known).getByText('1,000,000')).toBeInTheDocument();
    expect(within(known).getByText('131,072')).toBeInTheDocument();
    const unknown = screen.getByText('unknown').closest('tr') as HTMLElement;
    expect(within(unknown).getAllByText('上游未提供')).toHaveLength(3);
    expect(within(screen.getByText('plain').closest('tr') as HTMLElement).getByText('无已知能力')).toBeInTheDocument();
  });
  it('进入模型步骤优先读取候选缓存并按缓存渲染，仅手动同步才请求上游', async () => {
    let syncAttempts = 0;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target === '/api/v1/admin/channels/chan-1/models/candidates') {
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [{upstream_model_id: 'cached-model', already_added: false}],
        });
      }
      if (target.endsWith('/models/sync') && init?.method === 'POST') {
        syncAttempts++;
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T01:00:00Z',
          candidates: [{upstream_model_id: 'fresh-model', already_added: false}],
        });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" provider="deepseek" />);

    expect(await screen.findByRole('checkbox', {name: 'cached-model'}, {timeout: 5000})).toBeEnabled();
    expect(syncAttempts).toBe(0);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(await screen.findByRole('checkbox', {name: 'fresh-model'}, {timeout: 5000})).toBeEnabled();
    expect(syncAttempts).toBe(1);
  });
  it('进入模型步骤自动同步一次，失败后可手动重试', async () => {
    let syncAttempts = 0;
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        syncAttempts++;
        return syncAttempts === 1
          ? jsonResponse(503, {
              status: 503,
              code: 'GATEWAY_CHANNEL_UNAVAILABLE',
              detail: 'raw upstream response',
            })
          : jsonResponse(200, {
              channel_id: 'chan-1',
              synced_at: '2026-11-24T00:00:00Z',
              candidates: [{upstream_model_id: 'model-a', already_added: false}],
            });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" provider="deepseek" />);

    expect(await screen.findByText(/模型同步失败，请检查渠道连接或手动添加模型/)).toBeInTheDocument();
    expect(syncAttempts).toBe(1);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(await screen.findByRole('checkbox', {name: 'model-a'})).toBeEnabled();
    expect(syncAttempts).toBe(2);
  });

  it('候选表自带滚动区：列表内部滚动，表头与表体同宽不错位', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [{upstream_model_id: 'model-a', already_added: false}],
        });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ModelPicker channelId="chan-1" provider="deepseek" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    await screen.findByRole('checkbox', {name: 'model-a'});

    // 列表滚动区在表格内部：抽屉体不滚列表，列表自己滚
    const scroller = container.querySelector('.ant-table-body');
    expect(scroller).not.toBeNull();
    expect(scroller).toHaveStyle({maxHeight: `${CANDIDATE_LIST_HEIGHT}px`});
    // 表头与表体同宽：列宽合计等于抽屉内容区宽，不会出现表头裁剪/表体溢出的错位
    const headerTable = container.querySelector('.ant-table-header table');
    const bodyTable = container.querySelector('.ant-table-body table');
    expect(headerTable).toHaveStyle({width: `${CHANNEL_CONTENT_WIDTH}px`});
    expect(bodyTable).toHaveStyle({width: `${CHANNEL_CONTENT_WIDTH}px`});
  });

  it('同步候选展示渠道供应商品牌图标', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(200, {
          channel_id: 'ch1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [{upstream_model_id: 'deepseek-chat', already_added: false}],
        });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(
      <ModelPicker
        channelId="ch1"
        provider="deepseek"
        iconUrl="https://cloud.test/model-icons/deepseek.svg"
        autoSync={false}
      />,
    );
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    const row = await screen.findByRole('row', {name: /deepseek-chat/});
    expect(within(row).getByAltText('')).toHaveAttribute(
      'src',
      'https://cloud.test/model-icons/deepseek.svg',
    );
  });

  it('渠道抽屉合并目录时按上游模型 ID 去重，平台 ID 由供应商标识派生', async () => {
    let catalog: Array<{model_id: string; upstream_model_id: string}> = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(200, {
          channel_id: 'ch1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [],
        });
      }
      if (target === '/api/v1/admin/channels/ch1/models' && init?.method === 'POST') {
        const body = requestBody([target, init]);
        const models = body.models as Array<{upstream_model_id: string}>;
        const fresh = models.filter(
          model => !catalog.some(entry => entry.upstream_model_id === model.upstream_model_id),
        );
        catalog = [
          ...catalog,
          ...fresh.map(model => ({
            model_id: `deepseek/${model.upstream_model_id}`,
            upstream_model_id: model.upstream_model_id,
          })),
        ];
        return jsonResponse(200, {
          channel_id: 'ch1',
          added: fresh.length,
          skipped: models.length - fresh.length,
        });
      }
      if (!init?.method || init.method === 'GET') {
        return jsonResponse(200, [channelFixture({model_catalog: catalog, model_count: catalog.length})]);
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('tab', {name: '所有可用模型'}));
    await waitFor(() => expect(screen.getByRole('button', {name: '同步模型'})).toBeEnabled());
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'MiniMax/MiniMax-M4');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));
    await userEvent.click(screen.getByRole('tab', {name: '已添加模型'}));
    expect(await screen.findByText('MiniMax/MiniMax-M4')).toBeInTheDocument();

    // 同一上游 ID 再加一次：服务端幂等跳过，抽屉目录不重复
    await userEvent.click(screen.getByRole('tab', {name: '所有可用模型'}));
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'MiniMax/MiniMax-M4');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));
    expect(await screen.findByText('已添加 0，跳过 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', {name: '已添加模型'}));
    expect(screen.getAllByText('MiniMax/MiniMax-M4')).toHaveLength(1);
  });

  it('候选表不展示平台模型 ID，添加请求只带上游模型 ID', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target === '/api/v1/admin/channels/chan-1/models/sync') {
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [
            {upstream_model_id: 'model-a', already_added: false},
            {upstream_model_id: 'model-b', already_added: true},
          ],
        });
      }
      if (target === '/api/v1/admin/channels/chan-1/models' && init?.method === 'POST') {
        addedBodies.push(requestBody([target, init]));
        return jsonResponse(200, {channel_id: 'chan-1', added: 1, skipped: 0});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" provider="deepseek" autoSync={false} />);

    expect(screen.getByRole('button', {name: '添加所选'})).toBeDisabled();
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(await screen.findByRole('checkbox', {name: 'model-a'})).toBeEnabled();
    expect(screen.getByRole('checkbox', {name: 'model-b'})).toBeDisabled();
    expect(screen.queryByRole('columnheader', {name: '平台模型 ID'})).not.toBeInTheDocument();
    expect(screen.queryByText('deepseek/model-a')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', {name: 'model-a'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([{models: [{upstream_model_id: 'model-a'}]}]);
    expect(screen.getByRole('checkbox', {name: 'model-a'})).toBeDisabled();
    expect(screen.getByRole('checkbox', {name: 'model-b'})).toBeDisabled();
  });

  it('全选只选择当前搜索与未添加筛选结果', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [
            {upstream_model_id: 'model-a', already_added: false},
            {upstream_model_id: 'model-a-mini', already_added: false},
            {upstream_model_id: 'model-b', already_added: true},
            {upstream_model_id: 'claude-test', already_added: false},
          ],
        });
      }
      if (target.endsWith('/models') && init?.method === 'POST') {
        addedBodies.push(requestBody([target, init]));
        return jsonResponse(200, {channel_id: 'chan-1', added: 2, skipped: 0});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" provider="deepseek" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    await screen.findByRole('checkbox', {name: 'model-a'});

    await userEvent.click(screen.getByLabelText('候选状态'));
    await userEvent.click(await screen.findByText('仅未添加'));
    await userEvent.type(screen.getByLabelText('搜索模型'), 'model-a');
    expect(screen.queryByRole('checkbox', {name: 'claude-test'})).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', {name: 'model-b'})).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', {name: '全选当前筛选'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 2，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([
      {
        models: [{upstream_model_id: 'model-a'}, {upstream_model_id: 'model-a-mini'}],
      },
    ]);
  });

  it('同步失败仍可按上游模型 ID 手动添加', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(400, {
          status: 400,
          code: 'GATEWAY_PARAM_REJECTED',
          detail: '当前渠道协议不支持模型同步，请手动添加模型',
        });
      }
      if (target.endsWith('/models') && init?.method === 'POST') {
        addedBodies.push(requestBody([target, init]));
        return jsonResponse(200, {channel_id: 'chan-1', added: 1, skipped: 0});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" provider="deepseek" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(
      await screen.findByText(/当前渠道协议不支持模型同步，请手动添加模型/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'claude-upstream');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([{models: [{upstream_model_id: 'claude-upstream'}]}]);
  });

  it('批量添加后立即刷新抽屉目录', async () => {
    let catalog = channelFixture().model_catalog as Array<{
      model_id: string;
      upstream_model_id: string;
    }>;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (target === '/api/v1/admin/channels/ch1/models/sync') {
        return jsonResponse(200, {
          channel_id: 'ch1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [{upstream_model_id: 'model-a', already_added: false}],
        });
      }
      if (target === '/api/v1/admin/channels/ch1/models' && init?.method === 'POST') {
        catalog = [...catalog, {model_id: 'deepseek/model-a', upstream_model_id: 'model-a'}];
        return jsonResponse(200, {channel_id: 'ch1', added: 1, skipped: 0});
      }
      if (!init?.method || init.method === 'GET') {
        return jsonResponse(200, [channelFixture({model_catalog: catalog})]);
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '编辑渠道'}));
    await userEvent.click(await screen.findByRole('tab', {name: '所有可用模型'}));
    await userEvent.click(await screen.findByRole('checkbox', {name: 'model-a'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', {name: '已添加模型'}));
    expect(await screen.findByRole('row', {name: /^model-a/})).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
  });

  it('同步 503 隐藏上游原文并保留手动添加入口', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url) === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (String(url).endsWith('/models/sync')) {
        return jsonResponse(503, {
          status: 503,
          code: 'GATEWAY_CHANNEL_UNAVAILABLE',
          detail: 'raw upstream response: api_key=sk-sync-upstream-secret',
          trace_id: 'trace-sync-503',
        });
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ModelPicker channelId="chan-1" provider="deepseek" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    expect(
      await screen.findByText(/模型同步失败，请检查渠道连接或手动添加模型.*trace-sync-503/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-sync-upstream-secret');
    expect(container.textContent).not.toContain('raw upstream response');
    expect(screen.getByRole('button', {name: '手动添加模型'})).toBeEnabled();
  });
});

describe('ModelsPage 与模型配置抽屉（US-PLT-06/07/08）', {timeout: 120_000}, () => {
  it('模型列表与配置抽屉展示供应商品牌图标', async () => {
    const model = adminModelFixture({label: 'DeepSeek Chat'});
    await openModel(model);

    const listName = await screen.findByText('DeepSeek Chat');
    expect(listName.closest('tr')?.querySelector('img')).toHaveAttribute(
      'src',
      'https://cloud.test/model-icons/deepseek.svg',
    );
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    const drawer = screen.getByRole('dialog', {name: `配置模型 · ${model.label}`});
    expect(within(drawer).getByAltText('')).toHaveAttribute(
      'src',
      'https://cloud.test/model-icons/deepseek.svg',
    );
  });

  it('显示名称可保存覆盖', async () => {
    const model = adminModelFixture({label: 'Existing-Model', display_name: null});
    const fetchMock = await openModel(model);
    const input = screen.getByLabelText('显示名称');
    expect(input).toHaveAttribute('placeholder', 'Existing-Model');
    expect(input).toHaveValue('');
    await userEvent.type(input, ' 运营名称 ');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({
      display_name: '运营名称',
    });
  });

  it('显示名称可清空恢复自动名', async () => {
    const model = adminModelFixture({
      model_id: 'qwen3.8-flash',
      label: '运营旧名',
      display_name: '运营旧名',
    });
    const fetchMock = await openModel(model);
    const input = screen.getByLabelText('显示名称');
    expect(input).toHaveValue('运营旧名');
    expect(input).toHaveAttribute('placeholder', 'Qwen3.8-Flash');
    await userEvent.clear(input);
    expect(input).toHaveAttribute('placeholder', 'Qwen3.8-Flash');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({
      display_name: '',
    });
  });

  it.each([
    ['ß-model', 'ß-Model'],
    ['straße-model', 'Straße-Model'],
    ['MODEL\u00a0NAME', 'Model\u00a0name'],
    ['\u00a0gPT\u00a0', '\u00a0gpt\u00a0'],
    ['gPT\tTURBO', 'Gpt\tturbo'],
    ['   ', '   '],
  ])('显示名占位仅转换 ASCII 字母且仅 ASCII 空格分段（%s）', async (modelId, expected) => {
    await openModel(adminModelFixture({model_id: modelId, label: 'Unicode 模型'}));
    expect(screen.getByLabelText('显示名称')).toHaveAttribute('placeholder', expected);
  });

  it('显示名与平台价组合确认展示实际显示名前后值', async () => {
    const model = adminModelFixture({
      model_id: 'qwen3.8-flash',
      label: '运营旧名',
      display_name: '运营旧名',
    });
    const fetchMock = await openModel(model);
    await userEvent.clear(screen.getByLabelText('显示名称'));
    const coefficientInput = screen.getByLabelText('模型系数');
    await userEvent.clear(coefficientInput);
    await userEvent.type(coefficientInput, '2');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：发布运营旧名平台价')).toBeInTheDocument();
    const displayRow = screen.getByRole('row', {name: /显示名称/});
    expect(within(displayRow).getByText('运营旧名')).toBeInTheDocument();
    expect(within(displayRow).getByText('Qwen3.8-Flash')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({display_name: ''});
    expect(requestBody(callsWithMethod(fetchMock, 'POST')[0])).toMatchObject({
      model_id: 'qwen3.8-flash',
      coefficient: 2,
    });
  });

  it('主区首步为供应商原价、其次模型系数、最后平台价，且参考价字段已删除', async () => {
    const model = adminModelFixture();
    await openModel(model);
    const drawer = screen.getByRole('dialog', {name: `配置模型 · ${model.label}`});
    const text = drawer.textContent ?? '';
    expect(text).toContain('供应商原价');
    expect(text).toContain('平台价格设置');
    expect(text).toContain('平台价由服务端');
    expect(text.indexOf('供应商原价')).toBeLessThan(text.indexOf('平台价格设置'));
    expect(text.indexOf('平台价格设置')).toBeLessThan(text.indexOf('平台价由服务端'));
    expect(text).not.toContain('参考结构单价');
    expect(drawer.querySelector('[name$="cache_in_prompt_tokens"]')).toBeNull();
    expect(within(drawer).getByLabelText('输入（缓存未命中）')).toBeInTheDocument();
    expect(within(drawer).queryByLabelText(/原价状态|缓存命中状态|缓存写入状态|输出状态/)).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText('币种')).not.toBeInTheDocument();
    expect(within(drawer).queryByLabelText('原价单位')).not.toBeInTheDocument();
    expect(within(drawer).getByText(/币种与单位：USD/)).toBeInTheDocument();
    expect(within(drawer).getByLabelText('模型系数')).toBeInTheDocument();
    // 兑换比例只读展示当前平台比例，不提供逐模型输入
    expect(within(drawer).getByLabelText('平台兑换比例')).toHaveTextContent('1 元 = 1000 积分');
    expect(within(drawer).queryByLabelText(/兑换比例（显式输入占位）/)).not.toBeInTheDocument();
    expect(within(drawer).queryByText('用户价格')).not.toBeInTheDocument();
  });

  it('维度未补齐与系数未填展示告警态且模型不可用', async () => {
    const model = adminModelFixture({
      state: 'price_incomplete',
      cache_read_credits_per_mtok: null,
      provider_price: {
        ...adminModelFixture().provider_price!,
        cache_read_state: 'missing',
        cache_read_price: null,
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [model])));
    const view = renderPage(<ModelsPage />);
    expect(await screen.findByText('价格维度未补齐')).toBeInTheDocument();
    expect(screen.getByText('价格未配置')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    expect(
      (await screen.findAllByText(/价格维度未补齐：模型不可用，请补齐原价或填 0 表示不收费/)).length,
    ).toBeGreaterThan(0);
    view.unmount();

    const coefficientMissing = adminModelFixture({state: 'missing_coefficient', coefficient: null});
    const fetchMock = vi.fn(async () => jsonResponse(200, [coefficientMissing]));
    await openModelWith(fetchMock, coefficientMissing, '系数未填');
    expect(
      await screen.findAllByText('模型系数未填：模型不可用，请填写系数并发布平台价'),
    ).not.toHaveLength(0);
  });

  it('价格版本形态不一致展示待重发告警，并支持按当前描述重新发布平台价', async () => {
    const reason = '价格版本计价形态与模型描述不一致（历史版本须按当前描述重新发布）';
    const model = adminModelFixture({
      state: 'price_profile_mismatch',
      default_state: 'price_profile_mismatch',
      state_reason: reason,
      default_reason: reason,
    });
    const fetchMock = await openModel(model);
    const drawer = screen.getByRole('dialog', {name: `配置模型 · ${model.label}`});
    expect(within(drawer).getAllByText('价格版本待重发').length).toBeGreaterThan(0);
    expect(
      within(drawer).getByText('当前生效价格版本的计价形态与模型描述不一致（历史版本）：点击「保存」按当前描述重新发布平台价'),
    ).toBeInTheDocument();
    expect(within(drawer).queryByText(/价格维度未补齐：模型不可用/)).toBeNull();
    expect(within(drawer).queryByText(/存在未提供原价维度/)).toBeNull();

    // 未改任何字段直接保存：仍按当前描述重新发布平台价（不要求改系数凑新版本）
    await userEvent.click(within(drawer).getByRole('button', {name: '保存'}));
    expect(await screen.findByText(`二次确认：发布${model.label}平台价`)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(
      (fetchMock.mock.calls as Array<[string, RequestInit]>).some(
        ([url, init]) => String(url).endsWith('/model-prices') && init?.method === 'POST',
      ),
    ).toBe(true));
    const priceCall = (fetchMock.mock.calls as Array<[string, RequestInit]>).find(
      ([url, init]) => String(url).endsWith('/model-prices') && init?.method === 'POST',
    );
    expect(JSON.parse(String(priceCall?.[1]?.body))).toMatchObject({
      model_id: model.model_id,
      coefficient: model.coefficient,
      min_charge_credits: model.min_charge_credits,
    });
  });

  it('列表展示十种状态与平台价摘要，缺失显示价格未配置', async () => {
    const states: Array<[AdminModel['state'], string]> = [
      ['disabled', '已下架'],
      ['pending_config', '待配置'],
      ['missing_channel', '缺渠道'],
      ['missing_price', '缺价格'],
      ['price_profile_mismatch', '价格版本待重发'],
      ['price_incomplete', '价格维度未补齐'],
      ['missing_coefficient', '系数未填'],
      ['embedding_dimension_incomplete', '向量维度未补齐'],
      ['model_unknown', '模型用途未确定'],
      ['ready', '可用'],
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          200,
          states.map(([state], index) =>
            adminModelFixture({
              model_id: `model-${index}`,
              label: `模型 ${index}`,
              state,
              channel_ids: state === 'ready' ? ['ch1', 'ch2'] : [],
              upcoming_effective_from: state === 'ready' ? '2026-12-01T00:00:00Z' : null,
            }),
          ),
        ),
      ),
    );
    renderPage(<ModelsPage />);

    expect(await screen.findByText('模型 0')).toBeInTheDocument();
    ['模型', '状态', '默认思考', '当前价格摘要', '可路由渠道', '操作'].forEach(name => {
      expect(screen.getByRole('columnheader', {name})).toBeInTheDocument();
    });
    states.forEach(([, label]) => expect(screen.getAllByText(label).length).toBeGreaterThan(0));
    expect(screen.getByText('待生效')).toBeInTheDocument();
    expect(screen.getByText('2 个渠道')).toBeInTheDocument();
    expect(screen.getAllByText('输入 1000 / 输出 2000 积分/百万 token')).toHaveLength(10);
    expect(screen.queryByText(/level_map|thinking_ineffective_risk|display_group|sort_order/)).toBeNull();
  });

  it('平台价详情可由键盘焦点展开，缺失平台价显示价格未配置', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [adminModelFixture()])));
    const view = renderPage(<ModelsPage />);
    const trigger = await screen.findByRole('button', {name: '查看价格详情'});
    fireEvent.focus(trigger);
    const details = await screen.findByRole('tooltip');
    expect(within(details).getByText('输入（缓存未命中）/百万 token')).toBeInTheDocument();
    expect(within(details).getByText('输出/百万 token')).toBeInTheDocument();
    expect(within(details).getByText('最低计费')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    view.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [adminModelFixture({input_uncached_credits_per_mtok: null})]),
      ),
    );
    renderPage(<ModelsPage />);
    expect(await screen.findByText('价格未配置')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: '查看价格详情'})).not.toBeInTheDocument();
  });

  it('原价维度三态、思考模式输出价、阶梯与忙闲时段可提交，且先发原价再发平台价', async () => {
    const fetchMock = await openModel();
    const outputPrice = screen.getByLabelText('输出');
    await userEvent.clear(outputPrice);
    await userEvent.type(outputPrice, '3');
    await userEvent.type(screen.getByLabelText('思考模式输出价（可选）'), '4');

    await userEvent.click(screen.getByRole('button', {name: /展开高级价格选项/}));
    await userEvent.click(screen.getByRole('button', {name: '新增阶梯价'}));
    await replaceInput('阶梯输入原价', '1');
    await replaceInput('阶梯缓存命中', '0.2');
    await replaceInput('阶梯缓存写入', '1');
    await replaceInput('阶梯输出', '4');

    await userEvent.click(screen.getByRole('button', {name: '新增忙闲时段'}));
    await userEvent.type(screen.getByLabelText('时段名称'), 'idle');
    await userEvent.type(screen.getByLabelText('起始时刻'), '23:00');
    await userEvent.type(screen.getByLabelText('结束时刻'), '06:00');
    await userEvent.click(screen.getByLabelText('生效星期'));
    await userEvent.click(
      await screen.findByText('周日', {selector: '.ant-select-item-option-content'}),
    );
    await replaceInput('时段输入原价', '1');
    await replaceInput('时段缓存命中', '0.2');
    await replaceInput('时段缓存写入', '1');
    await replaceInput('时段输出', '4');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：发布现有模型原价与平台价')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(2));
    const posts = callsWithMethod(fetchMock, 'POST');
    expect(posts.map(([url]) => url)).toEqual([
      '/api/v1/admin/provider-prices',
      '/api/v1/admin/model-prices',
    ]);
    expect(requestBody(posts[0])).toMatchObject({
      model_id: 'existing-model',
      currency: 'USD',
      price_unit: '每百万 tokens',
      input_uncached_state: 'priced',
      input_uncached_price: 1,
      cache_read_state: 'priced',
      cache_read_price: 0.1,
      cache_write_state: 'priced',
      cache_write_price: 1.2,
      output_state: 'priced',
      output_price: 3,
      thinking_output_price: 4,
      tiers: [{
        up_to_input_tokens: 1000,
        input_uncached_price: 1,
        cache_read_price: 0.2,
        cache_write_price: 1,
        output_price: 4,
      }],
      time_bands: [{
        band_name: 'idle',
        band_start: '23:00',
        band_end: '06:00',
        weekdays: [7],
        input_uncached_price: 1,
        cache_read_price: 0.2,
        cache_write_price: 1,
        output_price: 4,
      }],
    });
    expect(requestBody(posts[1])).toMatchObject({
      model_id: 'existing-model',
      coefficient: 1,
      min_charge_credits: 0,
    });
    expect(requestBody(posts[1])).not.toHaveProperty('exchange_ratio');
  });

  it('模型系数与平台价按指定时间生效，预览随系数重算且不再手工录入平台价', async () => {
    const fetchMock = await openModel();
    const coefficient = screen.getByLabelText('模型系数');
    await userEvent.clear(coefficient);
    await userEvent.type(coefficient, '2');
    await userEvent.click(screen.getByLabelText('指定时间'));
    await userEvent.type(screen.getByLabelText('平台价生效时间'), '2026-12-01T00:00');
    expect(screen.queryByLabelText('输入价格（积分/百万 token）')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    const [url, init] = callsWithMethod(fetchMock, 'POST')[0];
    expect(url).toBe('/api/v1/admin/model-prices');
    const body = requestBody([url, init]);
    expect(body).toMatchObject({
      model_id: 'existing-model',
      coefficient: 2,
      min_charge_credits: 0,
      effective_from: new Date('2026-12-01T00:00').toISOString(),
    });
    expect(body).not.toHaveProperty('exchange_ratio');
  });

  it('当前生效版本冻结比例与平台当前比例不一致时展示冻结值并提示重新发布后按新比例生效', async () => {
    const model = adminModelFixture({exchange_ratio: 500});
    await openModel(model);
    const drawer = screen.getByRole('dialog', {name: `配置模型 · ${model.label}`});
    expect(within(drawer).getByLabelText('平台兑换比例')).toHaveTextContent('1 元 = 500 积分');
    expect(
      within(drawer).getByText(/平台兑换比例已调整为 1 元 = 1000 积分.*重新发布后按新比例生效/),
    ).toBeInTheDocument();
  });

  it('平台兑换比例未设置时展示提示并阻止发布平台价', async () => {
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method && init.method !== 'GET'
        ? jsonResponse(200, model)
        : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model, undefined, null);
    const drawer = screen.getByRole('dialog', {name: `配置模型 · ${model.label}`});
    expect(within(drawer).getByLabelText('平台兑换比例')).toHaveTextContent('未设置');
    expect(
      within(drawer).getByText('平台兑换比例未设置：请先到系统设置「计费设置」维护后再发布平台价'),
    ).toBeInTheDocument();
    const coefficient = screen.getByLabelText('模型系数');
    await userEvent.clear(coefficient);
    await userEvent.type(coefficient, '2');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    expect(
      (await screen.findAllByText('平台兑换比例未设置，请先在系统设置「计费设置」维护后再发布平台价'))
        .length,
    ).toBeGreaterThan(0);
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);
  });

  it('原价保存成功而平台价失败时展示部分成功，重试跳过已发布原价', async () => {
    let priceAttempts = 0;
    let listReads = 0;
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models' && (!init?.method || init.method === 'GET')) {
        listReads++;
        return jsonResponse(200, [model]);
      }
      if (target === '/api/v1/admin/exchange-ratio') {
        return jsonResponse(200, {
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
        });
      }
      if (target === '/api/v1/admin/provider-prices' && init?.method === 'POST') {
        return jsonResponse(200, {id: 'ppv-2', model_id: model.model_id, rate_version: 2});
      }
      if (target === '/api/v1/admin/model-prices' && init?.method === 'POST') {
        priceAttempts++;
        return priceAttempts === 1
          ? jsonResponse(500, {status: 500, code: 'INTERNAL_ERROR', detail: '平台价发布失败'})
          : jsonResponse(200, {id: 'mpv-2', model_id: model.model_id, rate_version: 2});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    await screen.findByText(model.label);
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    const outputPrice = screen.getByLabelText('输出');
    await userEvent.clear(outputPrice);
    await userEvent.type(outputPrice, '3');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    expect((await screen.findAllByText(/部分保存成功：供应商原价/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
    expect(callsWithMethod(fetchMock, 'POST').filter(([url]) =>
      String(url) === '/api/v1/admin/provider-prices')).toHaveLength(1);
    expect(priceAttempts).toBe(1);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(priceAttempts).toBe(2));
    expect(callsWithMethod(fetchMock, 'POST').filter(([url]) =>
      String(url) === '/api/v1/admin/provider-prices')).toHaveLength(1);
  });

  it('默认体验保存只提交两个业务字段', async () => {
    const fetchMock = await openModel(adminModelFixture());
    await chooseDefaultLevel('high');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: true,
      default_level: 'high',
    });
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);
  });

  it.each([
    ['deepseek-chat', 'deepseek-chat'],
    ['MiniMax/MiniMax-M4', 'MiniMax%2FMiniMax-M4'],
    ['dashscope/MiniMax/MiniMax-M4', 'dashscope%2FMiniMax%2FMiniMax-M4'],
  ])('默认设置按查询参数寻址「%s」，请求体不含平台模型 ID', async (modelId, encoded) => {
    const model = adminModelFixture({model_id: modelId});
    const fetchMock = await openModel(model);
    await chooseDefaultLevel('high');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(callsWithMethod(fetchMock, 'PUT')[0][0]).toBe(
      `/api/v1/admin/models/defaults?model_id=${encoded}`,
    );
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: true,
      default_level: 'high',
    });
  });

  it('默认设置保存失败展示标准错误体的 detail、code 与 trace_id，不追加 HTTP 状态码', async () => {
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PUT'
        ? jsonResponse(404, {
            status: 404,
            code: 'GATEWAY_MODEL_NOT_FOUND',
            detail: '模型不在平台目录：existing-model',
            trace_id: 'trace-defaults-404',
          })
        : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    await chooseDefaultLevel('high');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(
      await screen.findByText(
        '模型不在平台目录：existing-model（GATEWAY_MODEL_NOT_FOUND，trace_id: trace-defaults-404）',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/HTTP 404/)).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`})).toBeInTheDocument();
  });

  it.each([
    [
      'HTML 错误页',
      () =>
        new Response('<html><body>Bad Request</body></html>', {
          status: 400,
          headers: {'Content-Type': 'text/html'},
        }),
    ],
    ['空错误体', () => new Response(null, {status: 400})],
    [
      '框架默认错误 JSON',
      () =>
        jsonResponse(400, {
          timestamp: '2026-12-19T00:00:00Z',
          status: 400,
          error: 'Bad Request',
          path: '/api/v1/admin/models/defaults',
        }),
    ],
  ])('默认设置保存返回%s时显示 HTTP 400，且不残留看似已保存的值', async (_label, respond) => {
    const model = adminModelFixture();
    let acceptSave = false;
    let listReads = 0;
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return acceptSave ? jsonResponse(200, {...model, default_level: 'high'}) : respond();
      }
      listReads++;
      return jsonResponse(200, acceptSave ? [{...model, default_level: 'high'}] : [model]);
    });
    await openModelWith(fetchMock, model);
    await chooseDefaultLevel('high');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('模型配置保存失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`})).toBeInTheDocument();
    expect(screen.getByRole('cell', {name: '中'})).toBeInTheDocument();
    expect(listReads).toBe(1);
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1);
    expect(screen.queryByText('模型配置已保存')).not.toBeInTheDocument();

    acceptSave = true;
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(2));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[1])).toEqual({
      is_available: true,
      default_level: 'high',
    });
    await waitFor(() => expect(listReads).toBe(2));
  });

  it('列表上架开关下架确认后保存失败展示标准错误提示', async () => {
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PUT' ? new Response(null, {status: 400}) : jsonResponse(200, [model]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    const toggle = await screen.findByRole('switch', {name: `上架状态 ${model.label}`});
    await userEvent.click(toggle);
    expect(await screen.findAllByText(`下架${model.label}？`)).not.toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '下架'}));

    expect(await screen.findByText('上架状态更新失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1);
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: false,
      default_level: null,
    });
  });

  it('列表上架开关下架前展示影响确认', async () => {
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PUT'
        ? jsonResponse(200, {...model, is_available: false})
        : jsonResponse(200, [model]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    const toggle = await screen.findByRole('switch', {name: `上架状态 ${model.label}`});
    await userEvent.click(toggle);

    expect(await screen.findAllByText(`下架${model.label}？`)).not.toHaveLength(0);
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '下架'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: false,
      default_level: null,
    });
  });

  it('列表上架开关可直接上架已下架模型', async () => {
    const model = adminModelFixture({is_available: false, state: 'disabled'});
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PUT'
        ? jsonResponse(200, {...model, is_available: true})
        : jsonResponse(200, [model]),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    const toggle = await screen.findByRole('switch', {name: `上架状态 ${model.label}`});
    await userEvent.click(toggle);
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: true,
      default_level: null,
    });
  });

  it('向量模型与重排模型上架列不展示开关（按默认配置使用）', async () => {
    const embedding = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [512, 1024],
      dimension_default: 1024,
      effective_dimension: 1024,
      embedding_dimensions: 1024,
      state: 'ready',
      default_state: 'ready',
      is_available: false,
    });
    const rerank = adminModelFixture({
      model_id: 'dashscope/qwen3-rerank',
      label: 'Qwen3 Rerank',
      capabilities: ['rerank'],
      model_purpose: 'rerank',
      billing_profile: 'rerank_input',
      state: 'ready',
      default_state: 'ready',
      is_available: false,
    });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [embedding, rerank])));
    renderPage(<ModelsPage />);
    expect(await screen.findByText('Text Embedding V4')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByLabelText('上架不适用 Text Embedding V4')).toBeInTheDocument();
    expect(screen.getByLabelText('上架不适用 Qwen3 Rerank')).toBeInTheDocument();
  });

  it('向量模型显示维度下拉与默认 1024，不出现任意输入框', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [256, 512, 768, 1024],
      dimension_default: 1024,
      effective_dimension: 1024,
      embedding_dimensions: 1024,
      field_sources: {embedding_dimensions: 'registry'},
      provider_price: {
        ...adminModelFixture().provider_price!,
        billing_profile: 'embedding_input',
        cache_read_state: 'not_applicable',
        cache_read_price: null,
        cache_write_state: 'not_applicable',
        cache_write_price: null,
        output_state: 'not_applicable',
        output_price: null,
      },
      channel_ids: ['ch1'],
    });
    await openModelWith(vi.fn(async () => jsonResponse(200, [model])), model);

    const dimensionSelect = screen.getByRole('combobox', {name: '向量维度'});
    expect(dimensionSelect).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', {name: '向量维度'})).toBeNull();
    expect(dimensionSelect.closest('.ant-select')).toHaveTextContent('1024（默认）');
    expect(
      screen.getByText(
        '来源：模型登记（当前生效 1024，默认 1024；允许值：256/512/768/1024）',
      ),
    ).toBeInTheDocument();
  });

  it('向量维度未登记规格时禁止自由输入且提示告警', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/new-embed',
      label: 'New Embed',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [],
      dimension_default: null,
      effective_dimension: null,
      embedding_dimensions: null,
      field_sources: {embedding_dimensions: 'unknown'},
      state: 'embedding_dimension_incomplete',
      channel_ids: ['ch1'],
    });
    await openModelWith(vi.fn(async () => jsonResponse(200, [model])), model);

    expect(
      screen.getByText(/未登记维度规格：需先由运营补齐允许值与默认值，当前不可用于向量用途，禁止自由输入/),
    ).toBeInTheDocument();
    expect(screen.getByRole('combobox', {name: '向量维度'})).toBeDisabled();
    expect(screen.queryByRole('spinbutton', {name: '向量维度'})).toBeNull();
  });

  it('向量维度已补齐回显当前值与来源，选择允许值后经渠道契约保存', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [512, 768, 1024],
      dimension_default: 1024,
      effective_dimension: 768,
      embedding_dimensions: 768,
      field_sources: {embedding_dimensions: 'operator'},
      channel_ids: ['ch1'],
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);

    const dimensionSelect = screen.getByRole('combobox', {name: '向量维度'});
    expect(dimensionSelect.closest('.ant-select')).toHaveTextContent('768');
    expect(
      screen.getByText(
        '来源：运营覆盖（当前生效 768，默认 1024；允许值：512/768/1024）；留空清除运营覆盖并回落登记默认维度',
      ),
    ).toBeInTheDocument();
    await userEvent.click(dimensionSelect);
    await userEvent.click(
      await screen.findByText('1024（默认）', {selector: '.ant-select-item-option-content'}),
    );
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=dashscope%2Ftext-embedding-v4');
    expect(requestBody([target, init])).toEqual({embedding_dimensions: 1024});
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
  });

  it('向量维度留空清除运营覆盖并提交 null 回落默认维度', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [512, 1024],
      dimension_default: 1024,
      effective_dimension: 512,
      embedding_dimensions: 512,
      field_sources: {embedding_dimensions: 'operator'},
      channel_ids: ['ch1'],
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    const select = screen.getByRole('combobox', {name: '向量维度'}).closest('.ant-select');
    const clear = select?.querySelector('.ant-select-clear');
    expect(clear).not.toBeNull();
    fireEvent.mouseDown(clear as Element);
    fireEvent.click(clear as Element);
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=dashscope%2Ftext-embedding-v4');
    expect(requestBody([target, init])).toEqual({embedding_dimensions: null});
  });

  it('向量维度来自模型登记时标明来源，且重排与对话模型不显示该字段', async () => {
    const embedding = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [1024, 2048],
      dimension_default: 1024,
      effective_dimension: 2048,
      embedding_dimensions: 2048,
      field_sources: {embedding_dimensions: 'registry'},
      channel_ids: ['ch1'],
    });
    await openModelWith(vi.fn(async () => jsonResponse(200, [embedding])), embedding);
    expect(
      screen.getByText(
        '来源：模型登记（当前生效 2048，默认 1024；允许值：1024/2048）',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/留空清除运营覆盖/)).toBeNull();

    const rerank = adminModelFixture({
      model_id: 'dashscope/qwen3-rerank',
      label: 'Qwen3 Rerank',
      capabilities: ['rerank'],
      model_purpose: 'rerank',
      billing_profile: 'rerank_input',
      dimension_options: [],
      dimension_default: null,
      effective_dimension: null,
    });
    cleanup();
    await openModelWith(vi.fn(async () => jsonResponse(200, [rerank])), rerank);
    expect(screen.queryByLabelText('向量维度')).toBeNull();
  });

  it('非向量模型不显示向量维度补齐字段', async () => {
    await openModel(adminModelFixture());
    expect(screen.queryByLabelText('向量维度')).toBeNull();
  });

  it('向量维度保存失败展示标准错误体的 detail、code 与 trace_id', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [512, 1024],
      dimension_default: 1024,
      effective_dimension: 1024,
      embedding_dimensions: 1024,
      field_sources: {embedding_dimensions: 'registry'},
      state: 'ready',
      channel_ids: ['ch1'],
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? jsonResponse(400, {
            status: 400,
            code: 'GATEWAY_PARAM_REJECTED',
            detail: 'embedding_dimensions 必须属于 embedding_dimension_options',
            trace_id: 'trace-emb-400',
          })
        : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    await userEvent.click(screen.getByRole('combobox', {name: '向量维度'}));
    await userEvent.click(
      await screen.findByText('512', {selector: '.ant-select-item-option-content'}),
    );
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(
      await screen.findByText(
        'embedding_dimensions 必须属于 embedding_dimension_options（GATEWAY_PARAM_REJECTED，trace_id: trace-emb-400）',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`})).toBeInTheDocument();
  });

  it('向量与重排价格表单只显示实时输入原价、不适用维度与 Batch 未接入只读说明', async () => {
    const embedding = adminModelFixture({
      model_id: 'dashscope/text-embedding-v4',
      label: 'Text Embedding V4',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      dimension_options: [512, 1024],
      dimension_default: 1024,
      effective_dimension: 1024,
      embedding_dimensions: 1024,
      input_uncached_credits_per_mtok: 500,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      provider_price: {
        rate_version: 1,
        currency: 'CNY',
        price_unit: '每百万 tokens',
        billing_profile: 'embedding_input',
        input_uncached_state: 'priced',
        input_uncached_price: 0.5,
        cache_read_state: 'not_applicable',
        cache_read_price: null,
        cache_write_state: 'not_applicable',
        cache_write_price: null,
        output_state: 'not_applicable',
        output_price: null,
        thinking_output_price: null,
        tiers: [],
        time_bands: [],
      },
    });
    const fetchMock = await openModel(embedding);
    expect(screen.getByLabelText('输入（实时，每百万 tokens）')).toBeInTheDocument();
    expect(screen.queryByLabelText('输出')).toBeNull();
    expect(screen.queryByLabelText('缓存命中（缓存读）')).toBeNull();
    expect(screen.queryByLabelText('思考模式输出价（可选）')).toBeNull();
    expect(screen.getAllByText('不适用').length).toBeGreaterThanOrEqual(3);
    expect(screen.getByText('Batch 未接入')).toBeInTheDocument();
    expect(screen.getByText(/Batch 价目仅保留原始快照，不进入当前平台价，不可编辑/)).toBeInTheDocument();

    await replaceInput('输入（实时，每百万 tokens）', '0.6');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(2));
    const providerPost = callsWithMethod(fetchMock, 'POST')
      .find(([url]) => String(url) === '/api/v1/admin/provider-prices');
    expect(providerPost).toBeDefined();
    expect(requestBody(providerPost as [string, RequestInit])).toMatchObject({
      model_id: embedding.model_id,
      input_uncached_state: 'priced',
      input_uncached_price: 0.6,
      cache_read_state: 'not_applicable',
      cache_read_price: null,
      cache_write_state: 'not_applicable',
      cache_write_price: null,
      output_state: 'not_applicable',
      output_price: null,
      thinking_output_price: null,
      tiers: [],
      time_bands: [],
    });

    const rerank = adminModelFixture({
      model_id: 'dashscope/qwen3-rerank',
      label: 'Qwen3 Rerank',
      capabilities: ['rerank'],
      model_purpose: 'rerank',
      billing_profile: 'rerank_input',
      provider_price: {
        rate_version: 1,
        currency: 'CNY',
        price_unit: '每百万 tokens',
        billing_profile: 'rerank_input',
        input_uncached_state: 'priced',
        input_uncached_price: 0.6,
        cache_read_state: 'not_applicable',
        cache_read_price: null,
        cache_write_state: 'not_applicable',
        cache_write_price: null,
        output_state: 'not_applicable',
        output_price: null,
        thinking_output_price: null,
        tiers: [],
        time_bands: [],
      },
    });
    cleanup();
    await openModelWith(vi.fn(async () => jsonResponse(200, [rerank])), rerank);
    expect(screen.queryByLabelText('向量维度')).toBeNull();
    expect(screen.getByLabelText('输入（实时，每百万 tokens）')).toBeInTheDocument();
    expect(screen.queryByLabelText('输出')).toBeNull();
    expect(screen.getByText('Batch 未接入')).toBeInTheDocument();
  });

  it('决策模型不作为聊天上架、只显示实时输入价格摘要与价格表单且不显示向量维度', async () => {
    const decision = adminModelFixture({
      model_id: 'dashscope/decision-model',
      label: 'Decision Model',
      capabilities: [],
      model_purpose: 'decision',
      billing_profile: 'decision_input',
      is_available: false,
      input_uncached_credits_per_mtok: 120,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      provider_price: {
        rate_version: 1,
        currency: 'CNY',
        price_unit: '每百万 tokens',
        billing_profile: 'decision_input',
        input_uncached_state: 'priced',
        input_uncached_price: 0.6,
        cache_read_state: 'not_applicable',
        cache_read_price: null,
        cache_write_state: 'not_applicable',
        cache_write_price: null,
        output_state: 'not_applicable',
        output_price: null,
        thinking_output_price: null,
        tiers: [],
        time_bands: [],
      },
    });
    const fetchMock = await openModel(decision);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByLabelText('上架不适用 Decision Model')).toBeInTheDocument();
    expect(screen.getByText('输入 120 积分/百万 token')).toBeInTheDocument();
    expect(screen.getByText('缓存读/缓存写/输出不适用 · Batch 未接入')).toBeInTheDocument();
    expect(screen.queryByLabelText('向量维度')).toBeNull();
    expect(screen.getByLabelText('输入（实时，每百万 tokens）')).toBeInTheDocument();
    expect(screen.queryByLabelText('输出')).toBeNull();
    expect(screen.getByText('Batch 未接入')).toBeInTheDocument();
    void fetchMock;
  });

  it('模型用途运营覆盖可选决策用途', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/qwen4-35b-a3b',
      label: 'Qwen4-35B-A3B',
      model_purpose: 'unknown',
      billing_profile: 'unknown',
      descriptor_source: 'unknown',
      state: 'model_unknown',
      state_reason: '模型用途或计价形态未确定（未登记且无运营覆盖）',
      is_available: false,
      provider_price: null,
      rate_version: null,
      effective_from: null,
      coefficient: null,
      exchange_ratio: null,
      input_uncached_credits_per_mtok: null,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      min_charge_credits: null,
      channel_ids: ['ch1'],
      operator_overrides: {},
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    await userEvent.click(screen.getByRole('combobox', {name: '模型用途'}));
    expect(await screen.findByText('决策', {selector: '.ant-select-item-option-content'})).toBeInTheDocument();
  });

  it('未登记模型展示模型用途运营覆盖，选择用途后经渠道契约保存', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/qwen4-35b-a3b',
      label: 'Qwen4-35B-A3B',
      model_purpose: 'unknown',
      billing_profile: 'unknown',
      descriptor_source: 'unknown',
      state: 'model_unknown',
      state_reason: '模型用途或计价形态未确定（未登记且无运营覆盖）',
      is_available: false,
      provider_price: null,
      rate_version: null,
      effective_from: null,
      coefficient: null,
      exchange_ratio: null,
      input_uncached_credits_per_mtok: null,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      min_charge_credits: null,
      channel_ids: ['ch1'],
      operator_overrides: {},
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    expect(screen.getByText('模型用途未确定（未登记且无运营覆盖）：不可编辑价格')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', {name: '模型用途'}));
    await userEvent.click(await screen.findByText('对话', {selector: '.ant-select-item-option-content'}));
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=dashscope%2Fqwen4-35b-a3b');
    expect(requestBody([target, init])).toEqual({model_purpose: 'chat'});
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
  });

  it('已设置模型用途覆盖时清空回落供应商登记', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/qwen4-35b-a3b',
      label: 'Qwen4-35B-A3B',
      descriptor_source: 'operator',
      channel_ids: ['ch1'],
      operator_overrides: {model_purpose: 'chat', billing_profile: 'chat_token'},
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    const select = screen.getByRole('combobox', {name: '模型用途'}).closest('.ant-select');
    expect(select).toHaveTextContent('对话');
    const clear = select?.querySelector('.ant-select-clear');
    expect(clear).not.toBeNull();
    fireEvent.mouseDown(clear as Element);
    fireEvent.click(clear as Element);
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=dashscope%2Fqwen4-35b-a3b');
    expect(requestBody([target, init])).toEqual({model_purpose: null});
  });

  it('未登记向量模型可由运营补齐维度允许值与默认维度', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/new-embed',
      label: 'New Embed',
      capabilities: ['embedding'],
      model_purpose: 'embedding',
      billing_profile: 'embedding_input',
      descriptor_source: 'operator',
      operator_overrides: {model_purpose: 'embedding', billing_profile: 'embedding_input'},
      dimension_options: [],
      dimension_default: null,
      effective_dimension: null,
      embedding_dimensions: null,
      field_sources: {embedding_dimensions: 'unknown'},
      state: 'embedding_dimension_incomplete',
      channel_ids: ['ch1'],
      provider_price: null,
      rate_version: null,
      effective_from: null,
      coefficient: null,
      exchange_ratio: null,
      input_uncached_credits_per_mtok: null,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      min_charge_credits: null,
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PATCH' ? jsonResponse(200, channelFixture()) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    await userEvent.type(screen.getByLabelText('维度允许值'), '128, 256');
    await userEvent.click(screen.getByRole('combobox', {name: '默认维度'}));
    await userEvent.click(await screen.findByText('256', {selector: '.ant-select-item-option-content'}));
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=dashscope%2Fnew-embed');
    expect(requestBody([target, init])).toEqual({
      embedding_dimension_options: [128, 256],
      embedding_dimension_default: 256,
    });
  });

  it('决策模型按输入单向计价展示并保持非对话上架不适用', async () => {
    const model = adminModelFixture({
      model_id: 'dashscope/decision-model',
      label: 'Decision-Model',
      capabilities: ['text', 'vision'],
      model_purpose: 'decision',
      billing_profile: 'decision_input',
      descriptor_source: 'registry',
      dimension_options: [],
      dimension_default: null,
      effective_dimension: null,
      embedding_dimensions: null,
      state: 'ready',
      is_available: false,
      channel_ids: ['ch1'],
      input_uncached_credits_per_mtok: 300,
      cache_read_credits_per_mtok: null,
      cache_write_credits_per_mtok: null,
      output_credits_per_mtok: null,
      thinking_output_credits_per_mtok: null,
      provider_price: {
        rate_version: 1,
        currency: 'CNY',
        price_unit: '每百万tokens',
        billing_profile: 'decision_input',
        input_uncached_state: 'priced',
        input_uncached_price: 0.3,
        cache_read_state: 'not_applicable',
        cache_read_price: null,
        cache_write_state: 'not_applicable',
        cache_write_price: null,
        output_state: 'not_applicable',
        output_price: null,
        thinking_output_price: null,
        tiers: [],
        time_bands: [],
      },
    });
    const fetchMock = vi.fn(async () => jsonResponse(200, [model]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    expect(await screen.findByText('Decision-Model')).toBeInTheDocument();
    expect(screen.getByText('输入 300 积分/百万 token')).toBeInTheDocument();
    expect(screen.getByText('缓存读/缓存写/输出不适用 · Batch 未接入')).toBeInTheDocument();
    expect(screen.getByLabelText('上架不适用 Decision-Model')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    expect(await screen.findByText('模型描述：用途 决策 · 计价形态 决策输入 · 来源 registry')).toBeInTheDocument();
    expect(screen.getByLabelText('输入（实时，每百万 tokens）')).toBeInTheDocument();
    expect(screen.queryByLabelText('输出')).toBeNull();
    expect(screen.queryByLabelText('向量维度')).toBeNull();
  });

  it('空列表与加载失败都有明确反馈', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, []));
    vi.stubGlobal('fetch', fetchMock);
    const view = renderPage(<ModelsPage />);
    expect(await screen.findByText('暂无模型配置')).toBeInTheDocument();
    view.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(500, {status: 500, code: 'INTERNAL_ERROR', detail: '模型列表读取失败'}),
      ),
    );
    renderPage(<ModelsPage />);
    expect(await screen.findByText(/模型列表加载失败，请稍后重试/)).toBeInTheDocument();
  });

  async function replaceInput(label: string, value: string) {
    const input = screen.getByLabelText(label);
    await userEvent.clear(input);
    await userEvent.type(input, value);
  }

  async function openModel(model: AdminModel = adminModelFixture()) {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return jsonResponse(200, model);
      }
      if (init?.method === 'POST') {
        if (String(url).endsWith('/model-prices')) {
          return jsonResponse(200, {
            id: 'price-next',
            model_id: model.model_id,
            rate_version: (model.rate_version ?? 0) + 1,
            coefficient: model.coefficient,
            exchange_ratio: model.exchange_ratio,
            input_uncached_credits_per_mtok: model.input_uncached_credits_per_mtok,
            cache_read_credits_per_mtok: model.cache_read_credits_per_mtok,
            cache_write_credits_per_mtok: model.cache_write_credits_per_mtok,
            output_credits_per_mtok: model.output_credits_per_mtok,
            thinking_output_credits_per_mtok: model.thinking_output_credits_per_mtok,
            min_charge_credits: model.min_charge_credits ?? 0,
            effective_from: '2026-11-26T00:00:00Z',
            effective_to: null,
          });
        }
        if (String(url).endsWith('/provider-prices')) {
          return jsonResponse(200, {
            id: 'ppv-next',
            model_id: model.model_id,
            rate_version: (model.provider_price?.rate_version ?? 0) + 1,
          });
        }
        return jsonResponse(200, {published: true});
      }
      return jsonResponse(200, [model]);
    });
    await openModelWith(fetchMock, model);
    return fetchMock;
  }

  /** 渲染列表并打开指定模型的配置抽屉；请求行为由调用方的 fetch 桩决定（兑换比例 GET 由本助手按参数应答）。 */
  async function openModelWith(
    fetchMock: ReturnType<typeof vi.fn>,
    model: AdminModel,
    labelText?: string,
    platformRatio: number | null = 1000,
  ) {
    const wrapped = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/admin/exchange-ratio') {
        return jsonResponse(200, {
          ratio: platformRatio,
          version: platformRatio === null ? 0 : 1,
          updated_by: platformRatio === null ? null : 'op-1',
          updated_at: platformRatio === null ? null : '2026-12-22T00:00:00Z',
          affected: {
            models_to_republish: 0,
            models_pending_future: 0,
            derived_plans: 0,
            manual_plans: 0,
          },
        });
      }
      return (fetchMock as unknown as (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => Promise<Response>)(input, init);
    });
    vi.stubGlobal('fetch', wrapped);
    renderPage(<ModelsPage />);
    await screen.findByText(labelText ?? model.label);
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    await screen.findByLabelText('默认思考档');
    await waitFor(() =>
      expect(screen.getByLabelText('平台兑换比例')).not.toHaveTextContent('读取中'),
    );
  }

  async function chooseDefaultLevel(level: string) {
    const labels: Record<string, string> = {low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大'};
    await userEvent.click(screen.getByLabelText('默认思考档'));
    await userEvent.click(
      await screen.findByText(labels[level] ?? level, {selector: '.ant-select-item-option-content'}),
    );
  }
});

describe('价格三层纯计算辅助', () => {
  it('平台价预览按 原价×平台当前兑换比例×系数（积分/百万 token）推导，留空显示待补齐、0 按 0 计', () => {
    const model = adminModelFixture();
    const preview = derivePlatformPreview({
      ...providerPriceInitialValues(model),
      ...platformPriceInitialValues(model),
      coefficient: 2,
      cache_read_price: null,
      cache_write_price: 0,
    }, 500);
    expect(preview).not.toBeNull();
    expect(preview?.input_uncached).toBe(1000);
    expect(preview?.output).toBe(2000);
    expect(preview?.cache_read).toBeNull();
    expect(preview?.cache_write).toBe(0);
  });

  it('平台价预览示例：原价输入 5、输出 20、比例 100、系数 1 → 输入 500、输出 2000', () => {
    const model = adminModelFixture({
      provider_price: {
        ...adminModelFixture().provider_price!,
        input_uncached_price: 5,
        cache_read_price: 0,
        cache_write_price: 0,
        output_price: 20,
      },
    });
    const preview = derivePlatformPreview({
      ...providerPriceInitialValues(model),
      ...platformPriceInitialValues(model),
      coefficient: 1,
    }, 100);
    expect(preview).toEqual({
      input_uncached: 500,
      cache_read: 0,
      cache_write: 0,
      output: 2000,
      thinking_output: null,
    });
  });

  it('无状态字段：留空=missing、填 0=declared_free、上游 priced 0 保持 priced', () => {
    const model = adminModelFixture();
    const built = buildProviderPriceInput(model, {
      ...providerPriceInitialValues(model),
      cache_read_price: null,
      cache_write_price: 0,
    });
    expect(built.cache_read_state).toBe('missing');
    expect(built.cache_read_price).toBeNull();
    expect(built.cache_write_state).toBe('declared_free');
    expect(built.cache_write_price).toBeNull();
    expect(built.input_uncached_state).toBe('priced');

    const freeModel = adminModelFixture({
      provider_price: {
        ...adminModelFixture().provider_price!,
        cache_write_state: 'priced',
        cache_write_price: 0,
      },
    });
    const kept = buildProviderPriceInput(freeModel, providerPriceInitialValues(freeModel));
    expect(kept.cache_write_state).toBe('priced');
    expect(kept.cache_write_price).toBe(0);
  });

  it('系数或平台兑换比例缺失时不生成平台价预览，发布输入不含兑换比例', () => {
    const model = adminModelFixture();
    const values = {
      ...providerPriceInitialValues(model),
      ...platformPriceInitialValues(model),
      coefficient: null,
    };
    expect(derivePlatformPreview(values, 7)).toBeNull();
    expect(derivePlatformPreview({...values, coefficient: 2}, null)).toBeNull();
    const body = buildModelPriceInput(model, {...values, coefficient: 2});
    expect(body).toEqual({
      model_id: model.model_id,
      coefficient: 2,
      min_charge_credits: 0,
      effective_from: expect.any(String),
    });
    expect(body).not.toHaveProperty('exchange_ratio');
  });
});
