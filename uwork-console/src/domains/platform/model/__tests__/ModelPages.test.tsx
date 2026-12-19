import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AdminModel} from '@/api/model';
import ChannelsPage from '../ChannelsPage';
import ModelPicker from '../ModelPicker';
import ModelsPage from '../ModelsPage';
import {CANDIDATE_LIST_HEIGHT, CHANNEL_CONTENT_WIDTH} from '../channelLayout';
import {buildModelPriceInput, userPriceInitialValues} from '../ModelPriceForm';
import {estimateRound, referencePriceDisplay} from '../pricingMath';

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
    default_level: 'medium',
    min_charge_credits: 0,
    rate_version: 1,
    reference_price_credits_per_ktok: 1.25,
    display_name: null,
    input_credits_per_ktok: 1,
    output_credits_per_ktok: 2,
    cache_read_credits_per_ktok: 0.1,
    cache_write_credits_per_ktok: 1.2,
    cache_in_prompt_tokens: false,
    upcoming_effective_from: null,
    time_bands: [],
    provider_costs: [],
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
    expect(screen.getByDisplayValue('company-model')).toHaveAttribute('readonly');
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

  it('上游模型 ID 可编辑且请求不包含平台模型 ID', async () => {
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
    const upstreamInput = await screen.findByLabelText('上游模型 ID deepseek-chat');
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'deepseek-chat-v2');
    fireEvent.blur(upstreamInput);

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=deepseek-chat');
    expect(requestBody([target, init])).toEqual({upstream_model_id: 'deepseek-chat-v2'});
    expect(screen.getByDisplayValue('deepseek-chat')).toHaveAttribute('readonly');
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
    await userEvent.click(await screen.findByLabelText('能力 deepseek-chat'));
    await userEvent.click(await screen.findByText('深度思考'));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models?model_id=deepseek-chat');
    expect(requestBody([target, init])).toEqual({capabilities: ['thinking']});
    const addedRow = screen.getByRole('row', {name: /deepseek-chat/});
    expect(await within(addedRow).findByText('深度思考')).toBeInTheDocument();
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
    const addedRow = await screen.findByRole('row', {name: /deepseek-chat/});
    expect(within(addedRow).getByLabelText('能力 deepseek-chat')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));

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

    const upstreamInput = await screen.findByLabelText(`上游模型 ID ${modelId}`);
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'upstream-renamed');
    fireEvent.blur(upstreamInput);

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe(`/api/v1/admin/channels/ch1/models?model_id=${encoded}`);
    expect(requestBody([target, init])).toEqual({upstream_model_id: 'upstream-renamed'});
    expect(await screen.findByDisplayValue('upstream-renamed')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: `移除模型 ${modelId}`}));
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
    const upstreamInput = await screen.findByLabelText('上游模型 ID deepseek-chat');
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'deepseek-chat-v2');
    fireEvent.blur(upstreamInput);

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
    await userEvent.click(await screen.findByLabelText('能力 deepseek-chat'));
    await userEvent.click(await screen.findByText('深度思考'));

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

    expect(
      await screen.findByText(
        '渠道模型不存在：deepseek-chat（GATEWAY_MODEL_NOT_FOUND，trace_id: trace-remove-404）',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('平台模型 ID deepseek-chat')).toHaveValue('deepseek-chat');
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

    expect(await screen.findByText('渠道模型移除失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByLabelText('平台模型 ID deepseek-chat')).toHaveValue('deepseek-chat');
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
              candidates: [{upstream_model_id: 'model-a', already_added: false, model_ids: []}],
            });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" />);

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
          candidates: [{upstream_model_id: 'model-a', already_added: false, model_ids: []}],
        });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);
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
          candidates: [{upstream_model_id: 'deepseek-chat', already_added: false, model_ids: []}],
        });
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(
      <ModelPicker
        channelId="ch1"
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

  it('同一上游 ID 可继续关联不同平台模型，不按上游 ID 禁用', async () => {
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
          candidates: [{
            upstream_model_id: 'shared-upstream',
            already_added: false,
            model_ids: ['platform-a'],
          }],
        });
      }
      if (target.endsWith('/models') && init?.method === 'POST') {
        addedBodies.push(requestBody([target, init]));
        return jsonResponse(200, {channel_id: 'chan-1', added: 1, skipped: 0});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    await userEvent.click(await screen.findByRole('checkbox', {name: 'shared-upstream'}));
    const platformId = screen.getByLabelText('shared-upstream 平台模型 ID');
    await userEvent.clear(platformId);
    await userEvent.type(platformId, 'platform-a');
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));
    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', {name: 'shared-upstream'})).toBeEnabled();

    await userEvent.click(screen.getByRole('checkbox', {name: 'shared-upstream'}));
    await userEvent.clear(platformId);
    await userEvent.type(platformId, 'platform-b');
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));
    await waitFor(() => expect(addedBodies).toHaveLength(2));
    expect(addedBodies[1]).toEqual({
      models: [{model_id: 'platform-b', upstream_model_id: 'shared-upstream'}],
    });
  });

  it('渠道抽屉合并目录时只按平台模型 ID 去重', async () => {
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
        const models = body.models as Array<{model_id: string; upstream_model_id: string}>;
        catalog = [...catalog, ...models];
        return jsonResponse(200, {channel_id: 'ch1', added: models.length, skipped: 0});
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
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'shared-upstream');
    await userEvent.clear(screen.getByLabelText('手动平台模型 ID'));
    await userEvent.type(screen.getByLabelText('手动平台模型 ID'), 'platform-a');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));
    await userEvent.click(screen.getByRole('tab', {name: '已添加模型'}));
    expect(await screen.findByLabelText('平台模型 ID platform-a')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', {name: '所有可用模型'}));
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'shared-upstream');
    await userEvent.clear(screen.getByLabelText('手动平台模型 ID'));
    await userEvent.type(screen.getByLabelText('手动平台模型 ID'), 'platform-b');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));
    await userEvent.click(screen.getByRole('tab', {name: '已添加模型'}));
    expect(await screen.findByLabelText('平台模型 ID platform-b')).toBeInTheDocument();
  });

  it('同步候选可修改平台模型 ID，仅平台 ID 已存在项禁用', async () => {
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
            {upstream_model_id: 'model-a', already_added: false, model_ids: []},
            {upstream_model_id: 'model-b', already_added: true, model_ids: ['model-b']},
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
    renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);

    expect(screen.getByRole('button', {name: '添加所选'})).toBeDisabled();
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(await screen.findByRole('checkbox', {name: 'model-a'})).toBeEnabled();
    expect(screen.getByRole('checkbox', {name: 'model-b'})).toBeDisabled();

    await userEvent.click(screen.getByRole('checkbox', {name: 'model-a'}));
    const platformId = screen.getByLabelText('model-a 平台模型 ID');
    expect(platformId).toHaveValue('model-a');
    await userEvent.clear(platformId);
    await userEvent.type(platformId, 'platform-a');
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([
      {models: [{model_id: 'platform-a', upstream_model_id: 'model-a'}]},
    ]);
    expect(screen.getByRole('checkbox', {name: 'model-a'})).toBeEnabled();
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
            {upstream_model_id: 'model-a', already_added: false, model_ids: []},
            {upstream_model_id: 'model-a-mini', already_added: false, model_ids: []},
            {upstream_model_id: 'model-b', already_added: true, model_ids: ['model-b']},
            {upstream_model_id: 'claude-test', already_added: false, model_ids: []},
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
    renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);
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
        models: [
          {model_id: 'model-a', upstream_model_id: 'model-a'},
          {model_id: 'model-a-mini', upstream_model_id: 'model-a-mini'},
        ],
      },
    ]);
  });

  it('同步失败仍可手动新增平台模型', async () => {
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
    renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(
      await screen.findByText(/当前渠道协议不支持模型同步，请手动添加模型/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('手动上游模型 ID'), 'claude-upstream');
    await userEvent.clear(screen.getByLabelText('手动平台模型 ID'));
    await userEvent.type(screen.getByLabelText('手动平台模型 ID'), 'claude-platform');
    await userEvent.click(screen.getByRole('button', {name: '添加手动模型'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([
      {models: [{model_id: 'claude-platform', upstream_model_id: 'claude-upstream'}]},
    ]);
  });

  it('批量添加后立即刷新抽屉目录且平台 ID 只读', async () => {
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
          candidates: [{upstream_model_id: 'model-a', already_added: false, model_ids: []}],
        });
      }
      if (target === '/api/v1/admin/channels/ch1/models' && init?.method === 'POST') {
        catalog = [...catalog, {model_id: 'model-a', upstream_model_id: 'model-a'}];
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
    expect(await screen.findByLabelText('平台模型 ID model-a')).toHaveAttribute('readonly');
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
    const {container} = renderPage(<ModelPicker channelId="chan-1" autoSync={false} />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    expect(
      await screen.findByText(/模型同步失败，请检查渠道连接或手动添加模型.*trace-sync-503/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-sync-upstream-secret');
    expect(container.textContent).not.toContain('raw upstream response');
    expect(screen.getByRole('button', {name: '手动添加模型'})).toBeEnabled();
  });
});

describe('ModelsPage 与模型配置抽屉（US-PLT-06/07/08）', {timeout: 60_000}, () => {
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

  it('显示名与价格组合确认展示实际显示名前后值', async () => {
    const model = adminModelFixture({
      model_id: 'qwen3.8-flash',
      label: '运营旧名',
      display_name: '运营旧名',
    });
    const fetchMock = await openModel(model);
    await userEvent.clear(screen.getByLabelText('显示名称'));
    const priceInput = screen.getByLabelText('输入价格（积分/千 token）');
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, '3');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：发布运营旧名用户价格')).toBeInTheDocument();
    const displayRow = screen.getByRole('row', {name: /显示名称/});
    expect(within(displayRow).getByText('运营旧名')).toBeInTheDocument();
    expect(within(displayRow).getByText('Qwen3.8-Flash')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);

    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({display_name: ''});
  });

  it('参考价替代倍率展示', async () => {
    const model = adminModelFixture({reference_price_credits_per_ktok: 0.0875});
    await openModel(model);
    const drawer = within(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`}));

    expect(drawer.getByText('参考结构单价（服务端计算）')).toBeInTheDocument();
    expect(drawer.getByText('0.0875 积分/千 token')).toBeInTheDocument();
    expect(drawer.queryByText('用户倍率（服务端计算）')).not.toBeInTheDocument();
  });

  it('参考价缺配置显示价格未配置', async () => {
    const model = adminModelFixture({reference_price_credits_per_ktok: null});
    await openModel(model);
    const drawer = within(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`}));
    expect(drawer.getByText('价格未配置')).toBeInTheDocument();
  });

  it('列表参考价常显且价格详情可由键盘焦点展开', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [adminModelFixture({reference_price_credits_per_ktok: 0.0875})]),
      ),
    );
    renderPage(<ModelsPage />);

    expect(await screen.findByText('0.0875 积分/千 token')).toBeInTheDocument();
    expect(screen.queryByText('输入/千 token')).not.toBeInTheDocument();
    const trigger = screen.getByRole('button', {name: '查看价格详情'});
    fireEvent.focus(trigger);

    const details = await screen.findByRole('tooltip');
    expect(within(details).getByText('输入/千 token')).toBeInTheDocument();
    expect(within(details).getByText('输出/千 token')).toBeInTheDocument();
    expect(within(details).getByText('最低计费')).toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
  });

  it('列表无参考价时显示价格未配置', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [adminModelFixture({reference_price_credits_per_ktok: null})]),
      ),
    );
    renderPage(<ModelsPage />);

    expect(await screen.findByText('价格未配置')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: '查看价格详情'})).not.toBeInTheDocument();
  });

  it('新增分时价默认收起且展开后可提交', async () => {
    const fetchMock = await openModel();
    await expandAdvanced();
    expect(screen.queryByLabelText('起始时刻')).not.toBeInTheDocument();
    expect(screen.queryByText('23:30')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    await userEvent.type(screen.getByLabelText('起始时刻'), '23:30');
    await userEvent.type(screen.getByLabelText('结束时刻'), '00:10');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST').length).toBeGreaterThanOrEqual(1));
  });

  it('收起新增分时价会清空草稿且保留最低计费', async () => {
    const fetchMock = await openModel();
    await expandAdvanced();
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    await userEvent.type(screen.getByLabelText('起始时刻'), '23:30');
    const minimum = screen.getByLabelText('最低计费');
    await userEvent.clear(minimum);
    await userEvent.type(minimum, '2');
    await userEvent.click(screen.getByRole('button', {name: '收起新增分时价'}));

    expect(screen.queryByLabelText('起始时刻')).not.toBeInTheDocument();
    expect(Number((minimum as HTMLInputElement).value)).toBe(2);
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    expect(screen.getByLabelText('起始时刻')).toHaveValue('');
    expect(screen.getByLabelText('结束时刻')).toHaveValue('');
    expect(screen.queryByText('请同时填写分时价起始与结束时刻')).not.toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);
  });

  it('模型表配置内部横向滚动，操作列 fixed right', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [adminModelFixture()])));
    const {container} = renderPage(<ModelsPage />);
    const action = await screen.findByRole('columnheader', {name: '操作'});
    // antd 6 将固定列类名从 fix-left/right 更名为 fix-start/end；滚动容器为 ant-table-body
    expect(action).toHaveClass('ant-table-cell-fix-end');
    expect(action).toHaveClass('ant-table-cell-fix-sticky');
    const scroller = container.querySelector('.ant-table-body, .ant-table-content');
    expect(scroller).not.toBeNull();
    expect(scroller!).toHaveStyle({overflowX: 'auto'});
  });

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
            effective_from: '2026-11-26T00:00:00Z',
            effective_to: null,
          });
        }
        return jsonResponse(200, {published: true});
      }
      return jsonResponse(200, [model]);
    });
    await openModelWith(fetchMock, model);
    return fetchMock;
  }

  /** 渲染列表并打开指定模型的配置抽屉；请求行为由调用方的 fetch 桩决定。 */
  async function openModelWith(fetchMock: ReturnType<typeof vi.fn>, model: AdminModel) {
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    await screen.findByText(model.label);
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    await screen.findByLabelText('上架状态');
  }

  async function chooseDefaultLevel(level: string) {
    await userEvent.click(screen.getByLabelText('默认思考档'));
    await userEvent.click(
      await screen.findByText(level, {selector: '.ant-select-item-option-content'}),
    );
  }

  async function expandAdvanced() {
    await userEvent.click(screen.getByText('高级价格与财务选项'));
    expect(await screen.findByLabelText('最低计费')).toBeInTheDocument();
  }

  it('列表使用固定六列并展示服务端推导的五种状态', async () => {
    const states: Array<[AdminModel['state'], string]> = [
      ['disabled', '已下架'],
      ['pending_config', '待配置'],
      ['missing_channel', '缺渠道'],
      ['missing_price', '缺价格'],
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
    states.forEach(([, label]) => expect(screen.getByText(label)).toBeInTheDocument());
    expect(screen.getByText('待生效')).toBeInTheDocument();
    expect(screen.getByText('2 个渠道')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', {name: '默认窗口'})).toBeNull();
    expect(screen.getByRole('columnheader', {name: '可路由渠道'})).toHaveStyle({textAlign: 'right'});
    expect(screen.getByText('2 个渠道').closest('td')).toHaveStyle({fontVariantNumeric: 'tabular-nums'});
    expect(screen.getAllByText('1.25 积分/千 token')).toHaveLength(5);
    expect(screen.queryByText(/输入 1.*输出 2.*缓存读 0.1.*缓存写 1.2/)).toBeNull();
    expect(screen.queryByText(/level_map|thinking_ineffective_risk|display_group|sort_order/)).toBeNull();
  });

  it('抽屉不展示能力字段，默认档使用平台枚举且首屏进入用户价格', async () => {
    await openModel(
      adminModelFixture({
        state: 'pending_config',
        default_level: 'high',
      }),
    );

    expect(screen.queryByText(/131,072/)).toBeNull();
    expect(screen.queryByText('上下文窗口')).toBeNull();
    expect(screen.queryByText('思考能力')).toBeNull();
    expect(screen.getByText('deepseek')).toBeInTheDocument();
    expect(screen.getByLabelText('上架状态')).toBeInTheDocument();
    expect(screen.getByLabelText('默认思考档')).toBeInTheDocument();
    expect(screen.queryByRole('slider', {name: '默认窗口比例'})).toBeNull();
    expect(screen.queryByRole('button', {name: '恢复系统默认'})).toBeNull();
    expect(screen.queryByText(/平台默认窗口 tokens/)).toBeNull();
    expect(screen.getByText('用户价格')).toBeInTheDocument();
    expect(screen.queryByLabelText('level_map')).toBeNull();
    expect(screen.queryByLabelText('思考风险')).toBeNull();
    expect(screen.queryByLabelText('展示分组')).toBeNull();
    expect(screen.queryByLabelText('排序')).toBeNull();

    await userEvent.click(screen.getByRole('combobox', {name: '默认思考档'}));
    for (const level of ['off', 'low', 'medium', 'high', 'max']) {
      expect(
        await screen.findByText(level, {selector: '.ant-select-item-option-content'}),
      ).toBeInTheDocument();
    }
    await userEvent.click(
      screen.getByText('high', {selector: '.ant-select-item-option-content'}),
    );

    expect(screen.queryByLabelText('最低计费')).toBeNull();
    expect(screen.queryByLabelText('供应商成本价')).toBeNull();
    await expandAdvanced();
    expect(screen.getByText('供应商成本价')).toBeInTheDocument();
    expect(screen.queryByLabelText('输入成本（元/百万 token）')).toBeNull();
    await userEvent.click(screen.getByText('供应商成本价'));
    expect(await screen.findByLabelText('输入成本（元/百万 token）')).toBeInTheDocument();
  });

  it('默认体验保存只提交两个业务字段', async () => {
    const fetchMock = await openModel(adminModelFixture());
    await userEvent.click(screen.getByLabelText('默认思考档'));
    await userEvent.click(
      await screen.findByText('high', {selector: '.ant-select-item-option-content'}),
    );
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toEqual({
      is_available: true,
      default_level: 'high',
    });
    expect(screen.queryByRole('button', {name: '确认执行'})).toBeNull();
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

    // 失败：抽屉开着并给出状态码；列表仍是已保存值且未被刷新；没有成功反馈。
    expect(await screen.findByText('模型配置保存失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByRole('dialog', {name: `配置模型 · ${model.label}`})).toBeInTheDocument();
    expect(screen.getByRole('cell', {name: 'medium'})).toBeInTheDocument();
    expect(listReads).toBe(1);
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1);
    expect(screen.queryByText('模型配置已保存')).not.toBeInTheDocument();

    // 草稿留在表单里供重试：再次保存提交的是同一份变更，成功后才刷新列表。
    acceptSave = true;
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(2));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[1])).toEqual({
      is_available: true,
      default_level: 'high',
    });
    await waitFor(() => expect(listReads).toBe(2));
  });

  it('下架确认后保存返回非标准错误体：弹层提示与抽屉摘要都显示 HTTP 状态码，弹层保持可重试', async () => {
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === 'PUT' ? new Response(null, {status: 400}) : jsonResponse(200, [model]),
    );
    await openModelWith(fetchMock, model);
    await userEvent.click(screen.getByLabelText('上架状态'));
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    expect(await screen.findByText('二次确认：下架现有模型')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    expect(await screen.findByText('执行失败：请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(await screen.findByText('模型配置保存失败，请稍后重试（HTTP 400）')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '确认执行'})).toBeEnabled();
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1);
    // 下架未落库：任何地方都不得呈现「已下架」。
    expect(screen.queryByText('已下架')).not.toBeInTheDocument();
  });

  it('下架保存前展示影响确认', async () => {
    const fetchMock = await openModel();
    await userEvent.click(screen.getByLabelText('上架状态'));
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：下架现有模型')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PUT')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PUT')[0])).toMatchObject({is_available: false});
  });

  it('价格发布保留已有缓存输入口径，不静默改为 true', () => {
    const model = {...adminModelFixture(), cache_in_prompt_tokens: false};
    const values = {...userPriceInitialValues(model), min_charge_credits: 0};

    expect(buildModelPriceInput(model, values).cache_in_prompt_tokens).toBe(false);
  });

  it('分时价星期使用 ISO 1..7，周日提交为 7', async () => {
    const fetchMock = await openModel();
    await expandAdvanced();
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    await userEvent.type(screen.getByLabelText('起始时刻'), '09:00');
    await userEvent.type(screen.getByLabelText('结束时刻'), '10:00');
    await userEvent.click(screen.getByLabelText('生效星期'));
    await userEvent.click(
      await screen.findByText('周日', {selector: '.ant-select-item-option-content'}),
    );
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'POST')[0]).weekdays).toEqual([7]);
  });

  it('分时价失败后展示部分成功并刷新，重试跳过已发布价格', async () => {
    let bandAttempts = 0;
    let listReads = 0;
    const model = adminModelFixture();
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models' && (!init?.method || init.method === 'GET')) {
        listReads++;
        return jsonResponse(200, [model]);
      }
      if (target === '/api/v1/admin/model-prices' && init?.method === 'POST') {
        return jsonResponse(200, {id: 'price-2', model_id: model.model_id, rate_version: 7});
      }
      if (target === '/api/v1/admin/time-bands' && init?.method === 'POST') {
        bandAttempts++;
        return bandAttempts === 1
          ? jsonResponse(500, {
              status: 500,
              code: 'INTERNAL_ERROR',
              detail: 'raw upstream response must stay hidden',
            })
          : jsonResponse(200, {published: true});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelsPage />);
    await screen.findByText(model.label);
    await userEvent.click(screen.getByRole('button', {name: '配置'}));
    await expandAdvanced();
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    const input = screen.getByLabelText('输入价格（积分/千 token）');
    await userEvent.clear(input);
    await userEvent.type(input, '3');
    await userEvent.type(screen.getByLabelText('起始时刻'), '09:00');
    await userEvent.type(screen.getByLabelText('结束时刻'), '10:00');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    expect((await screen.findAllByText(/部分保存成功/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(listReads).toBeGreaterThan(1));
    expect(callsWithMethod(fetchMock, 'POST').filter(([url]) =>
      String(url) === '/api/v1/admin/model-prices',
    )).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(bandAttempts).toBe(2));
    expect(callsWithMethod(fetchMock, 'POST').filter(([url]) =>
      String(url) === '/api/v1/admin/model-prices',
    )).toHaveLength(1);
    const bandBody = requestBody(callsWithMethod(fetchMock, 'POST').filter(([url]) =>
      String(url) === '/api/v1/admin/time-bands',
    )[1]);
    expect(bandBody.rate_version).toBe(7);
  });

  it('用户价格变更走影响确认且不再暴露模型、供应商或版本输入', async () => {
    const fetchMock = await openModel();
    expect(screen.queryByLabelText('model_id')).toBeNull();
    expect(screen.queryByLabelText('provider')).toBeNull();
    expect(screen.queryByLabelText('rate_version')).toBeNull();
    const input = screen.getByLabelText('输入价格（积分/千 token）');
    await userEvent.clear(input);
    await userEvent.type(input, '3');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：发布现有模型用户价格')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    const body = requestBody(callsWithMethod(fetchMock, 'POST')[0]);
    expect(body).toMatchObject({
      model_id: 'existing-model',
      provider: 'deepseek',
      cache_in_prompt_tokens: false,
      input_credits_per_ktok: 3,
      output_credits_per_ktok: 2,
      cache_read_credits_per_ktok: 0.1,
      cache_write_credits_per_ktok: 1.2,
      min_charge_credits: 0,
    });
    expect(body).not.toHaveProperty('rate_version');
    expect(Number.isNaN(Date.parse(String(body.effective_from)))).toBe(false);
  });

  it('指定时间生效的用户价格提交 ISO 时间', async () => {
    const fetchMock = await openModel();
    await userEvent.click(screen.getByLabelText('指定时间'));
    await userEvent.type(screen.getByLabelText('用户价格生效时间'), '2026-12-01T00:00');
    const input = screen.getByLabelText('输入价格（积分/千 token）');
    await userEvent.clear(input);
    await userEvent.type(input, '3');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'POST')[0]).effective_from).toBe(
      new Date('2026-12-01T00:00').toISOString(),
    );
  });

  it('高级区可维护最低计费与分时价并提交对应发布请求', async () => {
    const fetchMock = await openModel();
    await expandAdvanced();
    await userEvent.click(screen.getByRole('button', {name: '新增分时价'}));
    const minimum = screen.getByLabelText('最低计费');
    await userEvent.clear(minimum);
    await userEvent.type(minimum, '2');
    await userEvent.type(screen.getByLabelText('起始时刻'), '23:30');
    await userEvent.type(screen.getByLabelText('结束时刻'), '00:10');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(2));
    const posts = callsWithMethod(fetchMock, 'POST');
    expect(posts.map(([url]) => url)).toEqual([
      '/api/v1/admin/model-prices',
      '/api/v1/admin/time-bands',
    ]);
    expect(requestBody(posts[0])).toMatchObject({min_charge_credits: 2});
    expect(requestBody(posts[1])).toMatchObject({
      model_id: 'existing-model',
      band_start: '23:30',
      band_end: '00:10',
      weekdays: [],
      pricing_mode: 'multiplier',
      multiplier: 0.8,
    });
    expect(requestBody(posts[1]).rate_version).toBe(2);
  });

  it('供应商成本价默认收起且变更走影响确认', async () => {
    const fetchMock = await openModel();
    await expandAdvanced();
    await userEvent.click(screen.getByText('供应商成本价'));
    const input = await screen.findByLabelText('输入成本（元/百万 token）');
    await userEvent.clear(input);
    await userEvent.type(input, '2');
    await userEvent.click(screen.getByRole('button', {name: '保存'}));

    expect(await screen.findByText('二次确认：发布现有模型供应商成本价')).toBeInTheDocument();
    expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1));
    const [url, init] = callsWithMethod(fetchMock, 'POST')[0];
    expect(url).toBe('/api/v1/admin/provider-prices');
    expect(requestBody([url, init])).toMatchObject({
      provider: 'deepseek',
      model_id: 'existing-model',
      currency: 'CNY',
      input_per_mtok: 2,
      output_per_mtok: 0,
      cache_read_per_mtok: 0,
      cache_write_per_mtok: 0,
      effective_to: null,
    });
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
});

describe('计价公式单测（真源=模型价格展示与显示名简化设计 §3/§6.1）', () => {
  it('参考价最多四位小数且零价保留', () => {
    expect(referencePriceDisplay(0.0875)).toBe('0.0875 积分/千 token');
    expect(referencePriceDisplay(1.2)).toBe('1.2 积分/千 token');
    expect(referencePriceDisplay(0)).toBe('0 积分/千 token');
  });

  it('算例 1 精算 82.25 积分', () => {
    const cost = estimateRound(
      {
        input_tokens: 50000,
        cache_read_tokens: 35000,
        output_tokens: 8000,
        cache_write_tokens: 5000,
      },
      {
        input_credits_per_ktok: 1.7,
        output_credits_per_ktok: 5.1,
        cache_read_credits_per_ktok: 0.17,
        cache_write_credits_per_ktok: 2.0,
      },
    );
    expect(cost).toBe(82.25);
  });

});
