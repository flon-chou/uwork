import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AdminModel} from '@/api/model';
import ChannelsPage from '../ChannelsPage';
import ModelPicker from '../ModelPicker';
import OverlayPage from '../OverlayPage';
import PricesPage from '../PricesPage';
import TimeBandsPage, {bandCostCompare, crossesMidnight} from '../TimeBandsPage';
import {BASE_STRUCTURE_PRICE, estimateRound, ratio, ratioDisplay} from '../pricingMath';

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

const deepseekPreset = {
  provider: 'deepseek',
  label: 'DeepSeek',
  thinking: '按模型后缀显式设置',
};

function channelFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ch1',
    name: '主渠道',
    provider: 'deepseek',
    provider_label: 'DeepSeek',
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
    context_size: 131072,
    supported_levels: ['medium'],
    state: 'ready',
    is_available: true,
    default_level: 'medium',
    default_window_ratio: 0.6,
    min_charge_credits: 0,
    rate_version: 1,
    ratio: 1,
    input_credits_per_ktok: 1,
    output_credits_per_ktok: 2,
    cache_read_credits_per_ktok: 0.1,
    cache_write_credits_per_ktok: 1.2,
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
  await userEvent.click(screen.getByRole('button', {name: '新建模型渠道'}));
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
  it('卡片显示连接状态、模型数量和最近探活，零模型标记待完善', async () => {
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
    expect(screen.getByText('1 个模型')).toBeInTheDocument();
    expect(screen.getByText(/HTTP 200/)).toBeInTheDocument();
    expect(screen.getByText(/42 ms/)).toBeInTheDocument();
    expect(screen.getByText(/结果：成功/)).toBeInTheDocument();
    expect(screen.getByText('待完善')).toBeInTheDocument();
    expect(screen.getAllByText(/未探活/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/优先级|权重|重试策略|参数映射/)).not.toBeInTheDocument();
  });

  it('空状态只提供新建模型渠道动作', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [])));
    renderPage(<ChannelsPage />);

    expect(await screen.findByText('暂无模型渠道')).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name: '新建模型渠道'})).toHaveLength(1);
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
    await userEvent.click(screen.getByRole('button', {name: '新建模型渠道'}));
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
        return jsonResponse(502, {
          status: 502,
          code: 'GATEWAY_UPSTREAM_ERROR',
          detail: 'raw upstream response: api_key=sk-preflight-secret',
          trace_id: 'trace-preflight-502',
        });
      }
      if (init?.method === 'POST') {
        throw new Error('预检失败后不得创建渠道');
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建模型渠道'}));
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.click(screen.getByRole('button', {name: '下一步'}));
    await userEvent.type(screen.getByLabelText('渠道名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-preflight-input');
    await userEvent.click(screen.getByRole('button', {name: '测试连接'}));

    expect(
      await screen.findByText(/连接测试失败，请检查密钥或地址后重试.*trace-preflight-502/),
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
    await userEvent.click(screen.getByRole('button', {name: '新建模型渠道'}));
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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));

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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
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
    expect(await screen.findByLabelText('API 密钥（留空则不变更）')).toHaveValue('');
    expect(container.innerHTML).not.toContain('sk-rotate-only');
  });

  it('自定义地址变化未提供新密钥时阻止保存', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [customChannelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('私有模型渠道');
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
    const upstreamInput = await screen.findByLabelText('上游模型 ID deepseek-chat');
    await userEvent.clear(upstreamInput);
    await userEvent.type(upstreamInput, 'deepseek-chat-v2');
    await userEvent.click(screen.getByRole('button', {name: '保存上游 ID'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    const [target, init] = callsWithMethod(fetchMock, 'PATCH')[0];
    expect(target).toBe('/api/v1/admin/channels/ch1/models/deepseek-chat');
    expect(requestBody([target, init])).toEqual({upstream_model_id: 'deepseek-chat-v2'});
    expect(screen.getByDisplayValue('deepseek-chat')).toHaveAttribute('readonly');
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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
    await userEvent.click(await screen.findByRole('button', {name: '移除模型 deepseek-chat'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1/models/deepseek-chat',
        expect.objectContaining({method: 'DELETE'}),
      ),
    );
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
    expect(await screen.findByText('尚未添加渠道模型')).toBeInTheDocument();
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
    await userEvent.click(screen.getByRole('button', {name: '停用'}));

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({status: 'disabled'});
    const enableButton = await screen.findByRole('button', {name: '启用'});
    expect(enableButton).toBeEnabled();
    await userEvent.click(enableButton);
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(2));
    expect(requestBody(callsWithMethod(fetchMock, 'PATCH')[1])).toEqual({status: 'active'});
    expect(await screen.findByRole('button', {name: '停用'})).toBeEnabled();
  });

  it('探活更新卡片结果且保持不发用户流量口径', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('/probe')) {
        return jsonResponse(200, {
          ok: true,
          http_status: 200,
          latency_ms: 55,
          checked_at: '2026-11-25T01:23:45Z',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByRole('button', {name: '探活'}));

    expect(await screen.findByText(/HTTP 200/)).toBeInTheDocument();
    expect(screen.getByText(/55 ms/)).toBeInTheDocument();
    expect(screen.getByText(/不发用户流量/)).toBeInTheDocument();
  });
});

describe('ModelPicker 与渠道模型接线（US-PLT-05）', {timeout: 60_000}, () => {
  it('同步候选可修改新增平台模型 ID，已添加项不可重复选择', async () => {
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
    renderPage(<ModelPicker channelId="chan-1" />);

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
    expect(screen.getByRole('checkbox', {name: 'model-a'})).toBeDisabled();
  });

  it('候选可关联已有平台模型并保持不同上游 ID', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target === '/api/v1/admin/models') {
        return jsonResponse(200, [adminModelFixture()]);
      }
      if (target.endsWith('/models/sync')) {
        return jsonResponse(200, {
          channel_id: 'chan-1',
          synced_at: '2026-11-24T00:00:00Z',
          candidates: [{upstream_model_id: 'vendor-model', already_added: false}],
        });
      }
      if (target.endsWith('/models') && init?.method === 'POST') {
        addedBodies.push(requestBody([target, init]));
        return jsonResponse(200, {channel_id: 'chan-1', added: 1, skipped: 0});
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ModelPicker channelId="chan-1" />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    const checkbox = await screen.findByRole('checkbox', {name: 'vendor-model'});
    await userEvent.click(checkbox);
    const row = screen.getByRole('row', {name: /vendor-model/});
    await userEvent.click(within(row).getByRole('radio', {name: '关联已有平台模型'}));
    await userEvent.click(screen.getByLabelText('vendor-model 关联平台模型'));
    await userEvent.click(await screen.findByText('现有模型（existing-model）'));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([
      {models: [{model_id: 'existing-model', upstream_model_id: 'vendor-model'}]},
    ]);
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
    renderPage(<ModelPicker channelId="chan-1" />);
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
    renderPage(<ModelPicker channelId="chan-1" />);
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
          candidates: [{upstream_model_id: 'model-a', already_added: false}],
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
    await userEvent.click(screen.getByRole('button', {name: '管理'}));
    await userEvent.click(await screen.findByRole('button', {name: '同步模型'}));
    await userEvent.click(await screen.findByRole('checkbox', {name: 'model-a'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(await screen.findByLabelText('平台模型 ID model-a')).toHaveAttribute('readonly');
    expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(0);
  });

  it('同步 502 隐藏上游原文并保留手动添加入口', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url) === '/api/v1/admin/models') {
        return jsonResponse(200, []);
      }
      if (String(url).endsWith('/models/sync')) {
        return jsonResponse(502, {
          status: 502,
          code: 'GATEWAY_UPSTREAM_ERROR',
          detail: 'raw upstream response: api_key=sk-sync-upstream-secret',
          trace_id: 'trace-sync-502',
        });
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ModelPicker channelId="chan-1" />);
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    expect(
      await screen.findByText(/模型同步失败，请检查渠道连接或手动添加模型.*trace-sync-502/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-sync-upstream-secret');
    expect(container.textContent).not.toContain('raw upstream response');
    expect(screen.getByRole('button', {name: '手动添加模型'})).toBeEnabled();
  });
});

describe('OverlayPage（US-PLT-06）', () => {
  it('官方卡字段与平台覆盖值并列；合并口径提示（能力官方卡为准、商业以云端为准）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [
          {
            model_id: 'model-a',
            context_size: 131072,
            thinking_supported: true,
            is_available: true,
            default_level: 'medium',
            default_window_ratio: 0.5,
          },
        ]),
      ),
    );
    renderPage(<OverlayPage />);
    expect(await screen.findByText('model-a')).toBeInTheDocument();
    expect(screen.getByText('131072')).toBeInTheDocument();
    expect(screen.getByText('支持')).toBeInTheDocument();
    expect(screen.getByText(/能力以官方卡为准，商业以云端为准/)).toBeInTheDocument();
  });

  it('修改既有模型覆盖：PUT 目标为选中记录 model_id，非 undefined', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return jsonResponse(200, {});
      }
      return jsonResponse(200, [
        {
          model_id: 'model-a',
          context_size: 131072,
          thinking_supported: true,
          is_available: true,
          default_level: 'medium',
          default_window_ratio: 0.5,
        },
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<OverlayPage />);
    await screen.findByText('model-a');
    await userEvent.click(screen.getByText('配置覆盖'));
    await userEvent.click(screen.getByRole('button', {name: '保存（二次确认）'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/model-overlays/model-a',
        expect.objectContaining({method: 'PUT'}),
      ),
    );
  });
});

describe('PricesPage（US-PLT-07）', () => {
  it('基准模型行标注；倍率物化展示（§5.10 算例 1：6.9×）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.includes('pricing-config')) {
          return jsonResponse(200, {announce_lead_days: 7});
        }
        return jsonResponse(200, {
          rate_version: 1,
          base_model_id: 'model-c',
          models: [
            {
              model_id: 'model-a',
              rate_version: 1,
              input_credits_per_ktok: 1.7,
              output_credits_per_ktok: 5.1,
              cache_read_credits_per_ktok: 0.17,
              cache_write_credits_per_ktok: 2.0,
              min_charge_credits: 0,
              cache_in_prompt_tokens: true,
              ratio: 6.9286,
            },
            {
              model_id: 'model-c',
              rate_version: 1,
              input_credits_per_ktok: 0.21,
              output_credits_per_ktok: 0.84,
              cache_read_credits_per_ktok: 0,
              cache_write_credits_per_ktok: 0,
              min_charge_credits: 0,
              cache_in_prompt_tokens: false,
              ratio: 1,
            },
          ],
        });
      }),
    );
    renderPage(<PricesPage />);
    expect(await screen.findByText('基准模型')).toBeInTheDocument();
    expect(screen.getAllByText('6.9×').length).toBeGreaterThan(0);
  });

  it('精算预览数值＝§5.10 算例 1 同值（82.25 积分）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.includes('pricing-config')) {
          return jsonResponse(200, {announce_lead_days: 7});
        }
        return jsonResponse(200, {
          rate_version: 1,
          base_model_id: 'model-c',
          models: [
            {
              model_id: 'model-a',
              rate_version: 1,
              input_credits_per_ktok: 1.7,
              output_credits_per_ktok: 5.1,
              cache_read_credits_per_ktok: 0.17,
              cache_write_credits_per_ktok: 2.0,
              min_charge_credits: 0,
              cache_in_prompt_tokens: true,
            },
          ],
        });
      }),
    );
    renderPage(<PricesPage />);
    await screen.findByText('model-a');
    await userEvent.click(screen.getByRole('tab', {name: /精算预览/}));
    await waitFor(() =>
      expect(screen.getByText(/典型会话成本（首个模型 model-a）：82\.25 积分/)).toBeInTheDocument(),
    );
  });
});

describe('TimeBandsPage（US-PLT-08）', () => {
  it('跨零点区间渲染为「跨零点」标签', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          rate_version: 1,
          models: [
            {
              model_id: 'model-a',
              time_bands: [
                {
                  id: 'b1',
                  band_start: '23:30',
                  band_end: '00:10',
                  weekdays: [],
                  pricing_mode: 'multiplier',
                  multiplier: 0.5,
                  rate_version: 1,
                },
                {
                  id: 'b2',
                  band_start: '09:00',
                  band_end: '18:00',
                  weekdays: [1, 2, 3, 4, 5],
                  pricing_mode: 'multiplier',
                  multiplier: 1.2,
                  rate_version: 1,
                },
              ],
            },
          ],
        }),
      ),
    );
    renderPage(<TimeBandsPage />);
    expect(await screen.findByText('23:30–00:10')).toBeInTheDocument();
    expect(screen.getByText('跨零点')).toBeInTheDocument();
    expect(screen.getByText('09:00–18:00')).toBeInTheDocument();
    expect(screen.queryByText('18:00–09:00')).toBeNull();
    expect(screen.getByText('1,2,3,4,5')).toBeInTheDocument();
    expect(screen.getByText('每日')).toBeInTheDocument();
  });

  it('重叠发布错误按服务端拦截呈现（界面只呈现）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) => {
        const target = String(url);
        if (target.includes('/api/v1/admin/time-bands')) {
          return jsonResponse(400, {
            status: 400,
            code: 'INTERNAL_ERROR',
            detail: '时段带重叠：与既有 00:00–08:00 重叠，发布被拦截',
          });
        }
        return jsonResponse(200, {rate_version: 1, models: []});
      }),
    );
    renderPage(<TimeBandsPage />);
    await screen.findByText('发布分时规则');
    await userEvent.type(screen.getByLabelText('model_id'), 'model-a');
    await userEvent.type(
      screen.getByLabelText(/生效时间/),
      '2026-12-01T00:00:00Z',
    );
    await userEvent.click(screen.getByRole('button', {name: /发布（二次确认）/}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(screen.getAllByText(/时段带重叠/).length).toBeGreaterThan(0),
    );
  });
});

describe('计价公式单测（真源=软件设计 §5.2.2/§5.2.3/§5.10，注释只引节号）', () => {
  it('基准结构单价 0.3675 与算例 1 倍率 6.93→6.9×', () => {
    expect(BASE_STRUCTURE_PRICE).toBe(0.3675);
    const modelRatio = ratio(1.7, 5.1, BASE_STRUCTURE_PRICE);
    expect(modelRatio).toBeCloseTo(6.9388, 3);
    expect(ratioDisplay(modelRatio)).toBe('6.9×');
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

  it('跨零点判定与典型轮成本对比', () => {
    expect(crossesMidnight('23:30', '00:10')).toBe(true);
    expect(crossesMidnight('09:00', '18:00')).toBe(false);
    const compare = bandCostCompare({pricing_mode: 'multiplier', multiplier: 0.5}, {input: 25.5, output: 40.8});
    expect(compare.base).toBeCloseTo(66.3, 6);
    expect(compare.banded).toBeCloseTo(33.15, 6);
  });
});
