// US-PLT-05/06/07/08 界面红线与关键交互：
// 密钥不回显（任何渲染路径无明文）；探活「不发用户流量」文案；覆盖合并口径提示；
// 跨零点渲染与二选一校验；重叠发布错误呈现；精算预览数值＝§5.10 算例 1 同值（82.25）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@/test/render';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import ChannelsPage from '../ChannelsPage';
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

function requestBody(call: [string, RequestInit]): Record<string, unknown> {
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

describe('ChannelsPage（US-PLT-05）', () => {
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

  it('普通编辑在 Drawer 内单次 PATCH，不叠确认 Modal 且密钥留空不变更', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, channelFixture({name: '主渠道（新）'}));
      }
      return jsonResponse(200, [channelFixture()]);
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
    const postCalls = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls).toHaveLength(0);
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
    expect(screen.getByText(/模型同步尚未接入/)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /同步/})).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: '添加模型'}));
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
