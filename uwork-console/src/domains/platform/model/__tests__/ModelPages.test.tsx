// US-PLT-05/06/07/08 界面红线与关键交互：
// 密钥不回显（任何渲染路径无明文）；探活「不发用户流量」文案；覆盖合并口径提示；
// 跨零点渲染与二选一校验；重叠发布错误呈现；精算预览数值＝§5.10 算例 1 同值（82.25）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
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
  base_url: 'https://api.deepseek.com/v1',
  param_mapping: {
    passthrough_fields: ['model', 'messages', 'reasoning_effort'],
    rename: {},
    protocol: 'openai',
  },
  thinking: '按模型后缀显式设置',
};

function channelFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ch1',
    name: '主渠道',
    provider: 'deepseek',
    base_url: 'http://upstream/v1',
    priority: 0,
    weight: 1,
    retry_policy: {max_retries: 2, timeout_ms: 30000},
    param_mapping: {
      passthrough_fields: ['model', 'messages'],
      rename: {reasoning_effort: 'effort'},
      protocol: 'openai',
    },
    model_catalog: [{model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'}],
    status: 'active',
    api_key_configured: true,
    updated_at: '2026-11-20T00:00:00Z',
    ...overrides,
  };
}

function anthropicChannelFixture(overrides: Record<string, unknown> = {}) {
  return channelFixture({
    param_mapping: {
      passthrough_fields: ['model', 'messages'],
      rename: {reasoning_effort: 'effort'},
      protocol: 'anthropic',
    },
    ...overrides,
  });
}

function requestBody(call: [string, RequestInit]): Record<string, unknown> {
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

function patchCalls(fetchMock: ReturnType<typeof vi.fn>): Array<[string, RequestInit]> {
  return (fetchMock.mock.calls as Array<[string, RequestInit]>).filter(
    ([, init]) => init?.method === 'PATCH',
  );
}

describe('ChannelsPage（US-PLT-05）', {timeout: 60_000}, () => {
  it('新建渠道先选预设且策略区无 JSON TextArea', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown) =>
        jsonResponse(200, String(url).includes('/channel-presets') ? [deepseekPreset] : []),
      ),
    );
    renderPage(<ChannelsPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建渠道'}));
    await userEvent.click(await screen.findByText('DeepSeek'));
    expect(screen.getByLabelText('供应商')).toHaveValue('deepseek');
    expect(screen.getByLabelText('API 地址')).toHaveValue('https://api.deepseek.com/v1');
    expect(screen.getByLabelText('API 密钥')).toHaveValue('');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('短创建提交连接与预设默认，成功后打开结构化 Drawer', async () => {
    let createBody: Record<string, unknown> | undefined;
    const created = channelFixture({
      name: 'DeepSeek 生产',
      base_url: deepseekPreset.base_url,
      param_mapping: deepseekPreset.param_mapping,
      retry_policy: {max_retries: 1, timeout_ms: 120000},
      model_catalog: [],
    });
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (init?.method === 'POST') {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(200, created);
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建渠道'}));
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.type(screen.getByLabelText('名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-only');
    await userEvent.click(screen.getByRole('button', {name: '创建并继续配置'}));

    expect(await screen.findByText('配置渠道 · DeepSeek 生产')).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: '连接'})).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: '模型'})).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: '策略'})).toBeInTheDocument();
    expect(createBody).toEqual({
      name: 'DeepSeek 生产',
      provider: 'deepseek',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-create-only',
      priority: 0,
      weight: 1,
      retry_policy: {max_retries: 1, timeout_ms: 120000},
      param_mapping: deepseekPreset.param_mapping,
      model_catalog: [],
    });
    expect(screen.getByLabelText('API 密钥（留空则不变更）')).toHaveValue('');
    expect(container.innerHTML).not.toContain('sk-create-only');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('创建网络异常不展示凭证原文，并保留已填写密钥', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (init?.method === 'POST') {
        throw new Error('request failed Authorization: Bearer sk-create-network-secret');
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建渠道'}));
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.type(screen.getByLabelText('名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-network-secret');
    await userEvent.click(screen.getByRole('button', {name: '创建并继续配置'}));

    expect(
      await screen.findByText('渠道创建失败，请检查填写内容后重试'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('API 密钥')).toHaveValue('sk-create-network-secret');
    expect(container.textContent).not.toContain('sk-create-network-secret');
    expect(container.textContent).not.toContain('request failed');
  });

  it('创建 502 隐藏上游原始详情并展示 trace_id', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.includes('/channel-presets')) {
        return jsonResponse(200, [deepseekPreset]);
      }
      if (init?.method === 'POST') {
        return jsonResponse(502, {
          status: 502,
          code: 'INTERNAL_ERROR',
          detail: 'raw upstream response: api_key=sk-create-upstream-secret',
          trace_id: 'trace-create-502',
        });
      }
      return jsonResponse(200, []);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await userEvent.click(screen.getByRole('button', {name: '新建渠道'}));
    await userEvent.click(await screen.findByText('DeepSeek'));
    await userEvent.type(screen.getByLabelText('名称'), 'DeepSeek 生产');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-create-input');
    await userEvent.click(screen.getByRole('button', {name: '创建并继续配置'}));

    expect(
      await screen.findByText(/渠道创建失败，请检查填写内容后重试.*trace-create-502/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-create-upstream-secret');
    expect(container.textContent).not.toContain('raw upstream response');
    expect(screen.getByLabelText('API 密钥')).toHaveValue('sk-create-input');
  });

  it('密钥仅「已配置」标签，任何渲染路径无明文（红线）', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(200, [channelFixture()])));
    const {container} = renderPage(<ChannelsPage />);
    expect(await screen.findByText('主渠道')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-live');
    expect(container.textContent).not.toContain('sk-');
  });

  it('探活展示结果与最近时间，含「不发用户流量」口径文案', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target.includes('/probe')) {
        return jsonResponse(200, {
          ok: true,
          http_status: 200,
          latency_ms: 42,
          checked_at: '2026-11-20T01:23:45Z',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('探活'));
    await waitFor(() =>
      expect(screen.getByText(/最近探活：连通（HTTP 200，42ms/)).toBeInTheDocument(),
    );
    expect(screen.getByText(/不发用户流量/)).toBeInTheDocument();
  });

  it('探活 502 隐藏原始详情并展示 trace_id', async () => {
    const fetchMock = vi.fn(async (url: unknown) => {
      if (String(url).includes('/probe')) {
        return jsonResponse(502, {
          status: 502,
          code: 'INTERNAL_ERROR',
          detail: 'raw probe failure: api_key=sk-probe-upstream-secret',
          trace_id: 'trace-probe-502',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('探活'));

    expect(
      await screen.findByText(/渠道探活失败，请稍后重试.*trace-probe-502/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-probe-upstream-secret');
    expect(container.textContent).not.toContain('raw probe failure');
  });

  it('普通编辑在 Drawer 内单次 PATCH，不叠确认 Modal 且密钥留空不变更', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, anthropicChannelFixture({name: '主渠道（新）'}));
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    expect(await screen.findByText('配置渠道 · 主渠道')).toBeInTheDocument();
    expect(screen.getByLabelText('API 密钥（留空则不变更）')).toHaveValue('');
    await userEvent.clear(screen.getByLabelText('名称'));
    await userEvent.type(screen.getByLabelText('名称'), '主渠道（新）');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1',
        expect.objectContaining({method: 'PATCH'}),
      ),
    );
    expect(screen.queryByText(/二次确认：/)).not.toBeInTheDocument();
    const patchCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'PATCH',
    ) as [string, RequestInit];
    expect(requestBody(patchCall)).toEqual({name: '主渠道（新）'});
    await screen.findByText('渠道已更新');
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    const postCalls = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls).toHaveLength(0);
  });

  it('修改 API 地址未重新输入密钥时阻止保存且不转发旧密钥', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [channelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    const address = screen.getByLabelText('API 地址');
    await userEvent.clear(address);
    await userEvent.type(address, 'https://new-origin.example/v1');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    expect(
      await screen.findByText('修改 API 地址必须重新输入 API 密钥'),
    ).toBeInTheDocument();
    expect(patchCalls(fetchMock)).toHaveLength(0);
    expect(screen.getByLabelText('API 密钥（留空则不变更）')).toHaveValue('');
  });

  it('修改 API 地址并输入新密钥时只提交新密钥', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(
          200,
          channelFixture({base_url: 'https://new-origin.example/v1'}),
        );
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    const address = screen.getByLabelText('API 地址');
    await userEvent.clear(address);
    await userEvent.type(address, 'https://new-origin.example/v1');
    await userEvent.type(
      screen.getByLabelText('API 密钥（留空则不变更）'),
      'sk-new-origin-only',
    );
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    expect(
      await screen.findByText('二次确认：更新渠道地址与密钥'),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-new-origin-only');
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({
      base_url: 'https://new-origin.example/v1',
      api_key: 'sk-new-origin-only',
    });
    expect(container.innerHTML).not.toContain('sk-new-origin-only');
  });

  it('API 地址拒绝凭据、查询串与片段', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [channelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    const address = screen.getByLabelText('API 地址');
    await userEvent.clear(address);
    await userEvent.type(address, 'https://user:password@upstream.example/v1?token=secret#frag');
    await userEvent.type(
      screen.getByLabelText('API 密钥（留空则不变更）'),
      'sk-new-origin',
    );
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    expect(
      await screen.findByText('请输入不含凭据、查询串或片段的合法 HTTP(S) 地址'),
    ).toBeInTheDocument();
    expect(patchCalls(fetchMock)).toHaveLength(0);
  });

  it('模型目录与策略均以结构化控件编辑，PATCH 保留未改嵌套字段', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channelFixture());
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    expect(document.querySelector('textarea')).toBeNull();

    await userEvent.click(screen.getByRole('tab', {name: '策略'}));
    const retries = screen.getByLabelText('最大重试次数');
    await userEvent.clear(retries);
    await userEvent.type(retries, '3');
    await userEvent.click(screen.getByLabelText('转发协议'));
    await userEvent.click(await screen.findByText('Anthropic'));
    const passthrough = screen.getByLabelText('透传字段');
    await userEvent.type(passthrough, 'temperature');
    await userEvent.keyboard('{Enter}');
    await userEvent.click(screen.getByRole('button', {name: '添加映射'}));
    const sourceInputs = screen.getAllByLabelText('原字段');
    const targetInputs = screen.getAllByLabelText('目标字段');
    await userEvent.type(sourceInputs[1], 'enable_thinking');
    await userEvent.type(targetInputs[1], 'thinking');

    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    expect(screen.getByRole('button', {name: '同步模型'})).toBeInTheDocument();
    expect(screen.getByText('手动添加')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('平台模型 ID（第 2 行）'), 'claude-test');
    await userEvent.type(screen.getByLabelText('上游模型 ID（第 2 行）'), 'claude-upstream');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1',
        expect.objectContaining({method: 'PATCH'}),
      ),
    );
    const patchCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'PATCH',
    ) as [string, RequestInit];
    expect(requestBody(patchCall)).toEqual({
      retry_policy: {max_retries: 3, timeout_ms: null},
      param_mapping: {
        passthrough_fields: ['model', 'messages', 'temperature'],
        rename: {reasoning_effort: 'effort', enable_thinking: 'thinking'},
        protocol: 'anthropic',
      },
      model_catalog: [
        {model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'},
        {model_id: 'claude-test', upstream_model_id: 'claude-upstream'},
      ],
    });
  });

  it('仅改重试策略时 PATCH 保留转发协议与参数映射', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(
          200,
          anthropicChannelFixture({retry_policy: {max_retries: 3, timeout_ms: 30000}}),
        );
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '策略'}));
    const retries = screen.getByLabelText('最大重试次数');
    await userEvent.clear(retries);
    await userEvent.type(retries, '3');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({
      retry_policy: {max_retries: 3, timeout_ms: null},
    });
    await screen.findByText('渠道已更新');
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
  });

  it('请求超时帮助文案与网关消费口径一致：范围 1000–120000、默认 120000', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [channelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '策略'}));

    expect(
      screen.getByText(
        '请求超时由网关与模型同步实时消费；有效范围 1000–120000 毫秒，越界值由服务端收敛，默认 120000 毫秒。',
      ),
    ).toBeInTheDocument();
    // 旧口径「字段已登记；运行时消费由后续任务接入」不得回归。
    expect(screen.queryByText(/后续任务接入/)).not.toBeInTheDocument();
    expect(screen.queryByText(/字段已登记/)).not.toBeInTheDocument();
  });

  it('仅改透传字段时 param_mapping 用 null 保留 rename 与 protocol', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, anthropicChannelFixture());
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '策略'}));
    const passthrough = screen.getByLabelText('透传字段');
    await userEvent.type(passthrough, 'temperature');
    await userEvent.keyboard('{Enter}');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({
      param_mapping: {
        passthrough_fields: ['model', 'messages', 'temperature'],
        rename: null,
        protocol: null,
      },
    });
  });

  it('仅改模型目录时 PATCH 保留转发协议与参数映射', async () => {
    const updatedCatalog = [
      {model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'},
      {model_id: 'claude-test', upstream_model_id: 'claude-upstream'},
    ];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, anthropicChannelFixture({model_catalog: updatedCatalog}));
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('平台模型 ID（第 2 行）'), 'claude-test');
    await userEvent.type(screen.getByLabelText('上游模型 ID（第 2 行）'), 'claude-upstream');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({model_catalog: updatedCatalog});
    await screen.findByText('渠道已更新');
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
  });

  it('模型目录移除后按整表替换提交剩余模型', async () => {
    const remaining = [{model_id: 'deepseek-pro', upstream_model_id: 'deepseek-pro'}];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, anthropicChannelFixture({model_catalog: remaining}));
      }
      return jsonResponse(200, [
        anthropicChannelFixture({
          model_catalog: [
            {model_id: 'deepseek-chat', upstream_model_id: 'deepseek-chat'},
            ...remaining,
          ],
        }),
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '移除模型 1'}));
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({model_catalog: remaining});
  });

  it('移除最后一个模型后允许提交空目录', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, anthropicChannelFixture({model_catalog: []}));
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '移除模型 1'}));
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    await waitFor(() => expect(patchCalls(fetchMock)).toHaveLength(1));
    expect(requestBody(patchCalls(fetchMock)[0])).toEqual({model_catalog: []});
  });

  it('模型目录平台 ID 重复时阻止保存并就地提示', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, [anthropicChannelFixture()]));
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '手动添加模型'}));
    await userEvent.type(screen.getByLabelText('平台模型 ID（第 2 行）'), 'deepseek-chat');
    await userEvent.type(screen.getByLabelText('上游模型 ID（第 2 行）'), 'other-upstream');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));

    expect(await screen.findByText('平台模型 ID 不能重复')).toBeInTheDocument();
    expect(patchCalls(fetchMock)).toHaveLength(0);
  });

  it('密钥轮换单独走 ConfirmChange，确认前后不回显明文', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channelFixture({updated_at: '2026-11-21T00:00:00Z'}));
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.type(screen.getByLabelText('API 密钥（留空则不变更）'), 'sk-rotate-only');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));
    expect(await screen.findByText('二次确认：轮换渠道密钥')).toBeInTheDocument();
    expect(screen.getByText(/轮换为新密钥（不回显）/)).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-rotate-only');
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1',
        expect.objectContaining({method: 'PATCH'}),
      ),
    );
    const patchCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'PATCH',
    ) as [string, RequestInit];
    expect(requestBody(patchCall)).toEqual({api_key: 'sk-rotate-only'});
    expect(await screen.findByLabelText('API 密钥（留空则不变更）')).toHaveValue('');
    expect(container.innerHTML).not.toContain('sk-rotate-only');
  });

  it('密钥轮换 502 在抽屉与 ConfirmChange 中均脱敏并保留 trace_id', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(502, {
          status: 502,
          code: 'INTERNAL_ERROR',
          detail: 'raw save failure: api_key=sk-save-upstream-secret',
          trace_id: 'trace-save-502',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.type(screen.getByLabelText('API 密钥（留空则不变更）'), 'sk-rotate-secret');
    await userEvent.click(screen.getByRole('button', {name: '保存变更'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));

    expect(
      await screen.findByText(/渠道保存失败，请稍后重试.*trace-save-502/),
    ).toBeInTheDocument();
    expect((await screen.findAllByText(/trace-save-502/)).length).toBeGreaterThanOrEqual(2);
    expect(document.body.innerHTML).not.toContain('sk-save-upstream-secret');
    expect(document.body.innerHTML).not.toContain('raw save failure');
    expect(screen.getByLabelText('API 密钥（留空则不变更）')).toHaveValue('sk-rotate-secret');
    expect(screen.getByText('二次确认：轮换渠道密钥')).toBeInTheDocument();
  });

  it('停用渠道单独走 ConfirmChange，仅提交状态字段', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channelFixture({status: 'disabled'}));
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('button', {name: '停用渠道'}));
    expect(await screen.findByText('二次确认：停用渠道')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '确认执行'}));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1',
        expect.objectContaining({method: 'PATCH'}),
      ),
    );
    const patchCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'PATCH',
    ) as [string, RequestInit];
    expect(requestBody(patchCall)).toEqual({status: 'disabled'});
  });
});

describe('ModelPicker 与渠道模型接线（Task 10）', {timeout: 60_000}, () => {
  it('同步后只添加勾选模型且已添加项不可重复添加', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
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
    render(<ModelPicker channelId="chan-1" />);

    expect(screen.getByRole('button', {name: '添加所选'})).toBeDisabled();
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    expect(await screen.findByRole('checkbox', {name: 'model-a'})).toBeEnabled();
    expect(screen.getByRole('checkbox', {name: 'model-b'})).toBeDisabled();
    expect(addedBodies).toHaveLength(0);

    await userEvent.click(screen.getByRole('checkbox', {name: 'model-a'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    expect(addedBodies).toEqual([
      {models: [{model_id: 'model-a', upstream_model_id: 'model-a'}]},
    ]);
    expect(screen.getByRole('checkbox', {name: 'model-a'})).toBeDisabled();
    expect(screen.getByRole('button', {name: '添加所选'})).toBeDisabled();
  });

  it('全选只选择当前搜索与未添加筛选结果', async () => {
    const addedBodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const target = String(url);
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
      }),
    );
    render(<ModelPicker channelId="chan-1" />);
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

  it('批量添加后立即刷新抽屉目录且不额外提交 PATCH', async () => {
    let catalog = channelFixture().model_catalog as Array<{
      model_id: string;
      upstream_model_id: string;
    }>;
    let listReads = 0;
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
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
        listReads += 1;
        return jsonResponse(200, [channelFixture({model_catalog: catalog})]);
      }
      throw new Error(`未预期的请求：${target}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
    await userEvent.click(await screen.findByRole('checkbox', {name: 'model-a'}));
    await userEvent.click(screen.getByRole('button', {name: '添加所选'}));

    expect(await screen.findByText('已添加 1，跳过 0')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText('平台模型 ID（第 2 行）')).toHaveValue('model-a'),
    );
    await waitFor(() => expect(listReads).toBeGreaterThanOrEqual(2));
    expect(patchCalls(fetchMock)).toHaveLength(0);
  }, 60_000);

  it('同步 502 隐藏上游原文并保留手动添加入口', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/models/sync')) {
        return jsonResponse(502, {
          status: 502,
          code: 'GATEWAY_UPSTREAM_ERROR',
          detail: 'raw upstream response: api_key=sk-sync-upstream-secret',
          trace_id: 'trace-sync-502',
        });
      }
      return jsonResponse(200, [channelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const {container} = renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    expect(
      await screen.findByText(/模型同步失败，请检查渠道连接或手动添加模型.*trace-sync-502/),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('sk-sync-upstream-secret');
    expect(container.textContent).not.toContain('raw upstream response');
    expect(screen.getByRole('button', {name: '手动添加模型'})).toBeEnabled();
  });

  it('Anthropic 同步 unsupported 时明确回退手动添加且不自动写入', async () => {
    const batchCalls: Array<[string, RequestInit]> = [];
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/models/sync')) {
        return jsonResponse(400, {
          status: 400,
          code: 'GATEWAY_PARAM_REJECTED',
          detail: '当前渠道协议不支持模型同步，请手动添加模型',
        });
      }
      if (target.endsWith('/models') && init?.method === 'POST') {
        batchCalls.push([target, init]);
        return jsonResponse(200, {channel_id: 'ch1', added: 1, skipped: 0});
      }
      return jsonResponse(200, [anthropicChannelFixture()]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    await screen.findByText('配置渠道 · 主渠道');
    await userEvent.click(screen.getByRole('tab', {name: '模型'}));
    await userEvent.click(screen.getByRole('button', {name: '同步模型'}));

    expect(
      await screen.findByText(/当前渠道协议不支持模型同步，请手动添加模型/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', {name: '手动添加模型'})).toBeEnabled();
    expect(batchCalls).toHaveLength(0);
  });
});

describe('OverlayPage（US-PLT-06）', () => {
  it('官方卡字段与平台覆盖值并列；合并口径提示（能力官方卡为准、商业云端为准）', async () => {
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

  // T13 页面-2 组件半边：修改既有覆盖的 PUT 目标＝选中记录 model_id（此前编辑态 model_id 非
  // 注册表单字段 → PUT 到 undefined）。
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
    // 默认 usage＝算例 1（输入 50000 含缓存读 35000、输出 8000、缓存写 5000）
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
    const fetchMock = vi.fn(async (url: unknown) => {
      const target = String(url);
      if (target.includes('/api/v1/admin/time-bands')) {
        return jsonResponse(400, {
          status: 400,
          code: 'INTERNAL_ERROR',
          detail: '时段带重叠：与既有 00:00–08:00 重叠，发布被拦截',
        });
      }
      return jsonResponse(200, {rate_version: 1, models: []});
    });
    vi.stubGlobal('fetch', fetchMock);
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
      {input_credits_per_ktok: 1.7, output_credits_per_ktok: 5.1, cache_read_credits_per_ktok: 0.17, cache_write_credits_per_ktok: 2.0},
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
