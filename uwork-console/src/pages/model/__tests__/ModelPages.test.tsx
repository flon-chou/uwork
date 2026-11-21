// US-PLT-05/06/07/08 界面红线与关键交互：
// 密钥不回显（任何渲染路径无明文）；探活「不发用户流量」文案；覆盖合并口径提示；
// 跨零点渲染与二选一校验；重叠发布错误呈现；精算预览数值＝§5.10 算例 1 同值（82.25）。

import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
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

describe('ChannelsPage（US-PLT-05）', () => {
  it('密钥仅「已配置」标签，任何渲染路径无明文（红线）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, [
          {
            id: 'ch1',
            name: '主渠道',
            provider: 'deepseek',
            base_url: 'http://upstream/v1',
            priority: 0,
            weight: 1,
            retry_policy: {},
            param_mapping: {},
            model_catalog: [],
            status: 'active',
            api_key_configured: true,
            updated_at: '2026-11-20T00:00:00Z',
          },
        ]),
      ),
    );
    const {container} = renderPage(<ChannelsPage />);
    expect(await screen.findByText('主渠道')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
    // 红线：任何渲染路径不出现密钥明文值（sk- 前缀样本）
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
      return jsonResponse(200, [
        {
          id: 'ch1',
          name: '主渠道',
          provider: 'deepseek',
          base_url: 'http://upstream/v1',
          priority: 0,
          weight: 1,
          retry_policy: {},
          param_mapping: {},
          model_catalog: [],
          status: 'active',
          api_key_configured: true,
        },
      ]);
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

  // T13 页面-2 组件半边：编辑目标 ID 来自选中记录（此前表单未注册 id 字段，values.id 恒 undefined
  // → 编辑误走创建分支，新增同名渠道）。
  it('编辑渠道（密钥留空）走 PATCH 且目标 ID 来自选中记录，不发生创建', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        return jsonResponse(200, {id: 'ch1'});
      }
      return jsonResponse(200, [
        {
          id: 'ch1',
          name: '主渠道',
          provider: 'deepseek',
          base_url: 'http://upstream/v1',
          priority: 0,
          weight: 1,
          retry_policy: {},
          param_mapping: {},
          model_catalog: [],
          status: 'active',
          api_key_configured: true,
          updated_at: '2026-11-20T00:00:00Z',
        },
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage(<ChannelsPage />);
    await screen.findByText('主渠道');
    await userEvent.click(screen.getByText('编辑'));
    // 密钥留空直接保存
    await userEvent.click(screen.getByRole('button', {name: '保存（二次确认）'}));
    await userEvent.click(await screen.findByRole('button', {name: '确认执行'}));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/admin/channels/ch1',
        expect.objectContaining({method: 'PATCH'}),
      ),
    );
    // 密钥留空＝不变更：PATCH 体不含 api_key
    const patchCall = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.find(
      ([, i]) => (i as RequestInit | undefined)?.method === 'PATCH',
    ) as [string, RequestInit];
    expect(String(patchCall[1].body)).not.toContain('api_key');
    // 全程无创建 POST（不含探活）
    const postCalls = (fetchMock as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([, i]) => (i as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCalls).toHaveLength(0);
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
