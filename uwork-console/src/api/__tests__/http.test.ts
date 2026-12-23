// http 封装：RFC 9457 错误体解析（code/title/detail/trace_id）；401 清当前域令牌并跳对应入口登录页；
// 双入口会话域（console-ui.md §2）：两域令牌分储互不串用、按当前所在域携带。

import {afterEach, describe, expect, expectTypeOf, it, vi} from 'vitest';
import {
  getExchangeRatio,
  getUsageProfile,
  listAdminModels,
  preflightChannel,
  publishProviderPrice,
  removeChannelModel,
  updateChannelModel,
  updateExchangeRatio,
  updateModelDefaults,
  updateUsageProfile,
  type AdminModel,
  type Channel,
  type ModelCapability,
  type ModelPricePublishInput,
  type UsageProfileView,
} from '../model';
import {createPlan, updatePlan, type Plan} from '../plan';
import {
  createOrder,
  listPublicPlans,
  type CreateOrderInput,
  type PublicPlan,
} from '../organization';
import {
  ApiRequestError,
  accessToken,
  clearToken,
  currentDomain,
  formatApiError,
  request,
  sanitizeApiError,
  storeToken,
} from '../http';

function stubFetch(status: number, body: unknown) {
  return vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), {
      status,
      headers: {'Content-Type': 'application/json'},
    }),
  );
}

/** 固定当前路径（入口域判定依据）并捕获跳转。 */
function stubLocation(pathname: string) {
  const assign = vi.fn();
  Object.defineProperty(window, 'location', {
    writable: true,
    value: {pathname, assign},
  });
  return assign;
}

/** 取第 index 次调用的请求 URL 与 Authorization 头。 */
function requestOf(fetchMock: ReturnType<typeof stubFetch>, index = 0) {
  const [url, init] = fetchMock.mock.calls[index] as unknown as [string, RequestInit];
  return {
    url: String(url),
    authorization: (init.headers as Record<string, string>)['Authorization'],
  };
}

function requestBody(fetchMock: ReturnType<typeof stubFetch>, index = 0) {
  const [, init] = fetchMock.mock.calls[index] as unknown as [string, RequestInit];
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  stubLocation('/');
  window.localStorage.clear();
});

describe('http.request', () => {
  it('成功响应直接返回资源 JSON（无包装层）', async () => {
    stubLocation('/ops/model/channels');
    vi.stubGlobal('fetch', stubFetch(200, {id: 'ch1', name: 'primary'}));
    const result = await request<{id: string; name: string}>('/api/v1/admin/channels');
    expect(result).toEqual({id: 'ch1', name: 'primary'});
  });

  it('错误响应解析 RFC 9457 体并抛 ApiRequestError', async () => {
    stubLocation('/ops/capability-market');
    vi.stubGlobal(
      'fetch',
      stubFetch(409, {
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'CAPABILITY_VERSION_EXISTS',
        detail: '同版本已发布，版本不可变',
        trace_id: 'trace-9',
      }),
    );
    const error = await request('/api/v1/admin/capabilities/x/versions/1.0.0/publish', {method: 'POST'}).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiRequestError);
    const problem = (error as ApiRequestError).problem;
    expect(problem.code).toBe('CAPABILITY_VERSION_EXISTS');
    expect(problem.title).toBe('Conflict');
    expect(problem.detail).toBe('同版本已发布，版本不可变');
    expect(problem.trace_id).toBe('trace-9');
    expect(problem.status).toBe(409);
  });

  it('401 清除令牌并跳转登录页', async () => {
    const assign = stubLocation('/ent/members');
    storeToken('stale-token');
    expect(accessToken()).toBe('stale-token');
    vi.stubGlobal('fetch', stubFetch(401, {status: 401, code: 'AUTH_INVALID_CREDENTIALS'}));
    await expect(request('/api/v1/me/organization')).rejects.toBeInstanceOf(ApiRequestError);
    expect(accessToken()).toBeNull();
    expect(assign).toHaveBeenCalledWith('/login');
  });

  it('403 不跳转（页面层提示无权限），错误体可读', async () => {
    const assign = stubLocation('/ops/model/channels');
    vi.stubGlobal(
      'fetch',
      stubFetch(403, {status: 403, code: 'ADMIN_FORBIDDEN', detail: '仅平台运营可访问管理端'}),
    );
    const error = (await request('/api/v1/admin/channels').catch((e: unknown) => e)) as ApiRequestError;
    expect(error.problem.code).toBe('ADMIN_FORBIDDEN');
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('模型商业化域 API', () => {
  const channel: Channel = {
    id: 'ch1',
    name: 'DeepSeek 生产',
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
    last_probe_at: '2026-11-25T00:00:00Z',
    last_probe_ok: true,
    last_probe_http_status: 200,
    last_probe_latency_ms: 86,
    updated_at: '2026-11-25T00:00:00Z',
  };

  const adminModel: AdminModel = {
    model_id: 'deepseek-chat',
    label: 'DeepSeek Chat',
    provider: 'deepseek',
    icon_url: 'https://cloud.test/model-icons/deepseek.svg',
    state: 'ready',
    model_kind: 'chat',
    pricing_scheme: 'token_four_dim',
    is_available: true,
    default_level: 'high',
    rate_version: 3,
    effective_from: '2026-11-01T00:00:00Z',
    effective_to: null,
    upcoming_effective_from: null,
    coefficient: 1,
    exchange_ratio: 1000,
    min_charge_credits: 1,
    input_uncached_credits_per_mtok: 2000,
    output_credits_per_mtok: 8000,
    cache_read_credits_per_mtok: 500,
    cache_write_credits_per_mtok: 2500,
    thinking_output_credits_per_mtok: null,
    provider_price: {
      rate_version: 3,
      currency: 'USD',
      price_unit: '每百万 tokens',
      input_uncached_state: 'priced',
      input_uncached_price: 2,
      cache_read_state: 'priced',
      cache_read_price: 0.5,
      cache_write_state: 'priced',
      cache_write_price: 2.5,
      output_state: 'priced',
      output_price: 8,
      thinking_output_price: null,
      tiers: [],
      time_bands: [],
    },
    display_name: null,
    channel_ids: ['ch1'],
  };

  const plan: Plan = {
    plan_id: 'pln1',
    code: 'personal-monthly',
    name: '个人月付',
    audience: 'personal',
    status: 'active',
    price: 29.9,
    currency: 'CNY',
    billing_cycle: 'monthly',
    credits_included: 3000,
    credits_source: 'manual',
    bonus_credits: 300,
    validity_days: 365,
    seat_count: null,
    config_version: 2,
  };

  const publicPlan: PublicPlan = {
    plan_id: 'pln-org',
    name: '组织月付',
    audience: 'organization',
    status: 'active',
    price: 99,
    currency: 'CNY',
    billing_cycle: 'monthly',
    credits_included: 10000,
    bonus_credits: 1000,
    validity_days: 365,
    seat_count: 10,
    config_version: 4,
  };

  it('渠道编辑响应包含非敏感模型目录与探活延迟', () => {
    expect(channel.model_catalog).toHaveLength(1);
    expect(channel.custom_base_url).toBeNull();
    expect(channel.custom_protocol).toBeNull();
    expect(channel.last_probe_latency_ms).toBe(86);
    expectTypeOf<Channel['model_catalog']>().toEqualTypeOf<
      Array<{model_id: string; upstream_model_id: string; capabilities?: ModelCapability[]}>
    >();
    expectTypeOf<Channel['last_probe_latency_ms']>().toEqualTypeOf<number | null>();
  });

  it('渠道预检提交精简连接信息并返回探活结果', async () => {
    stubLocation('/ops/model/channels');
    const fetchMock = stubFetch(200, {
      ok: true,
      http_status: 200,
      latency_ms: 42,
      checked_at: '2026-11-25T00:00:00Z',
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await preflightChannel({
      provider: 'deepseek',
      api_key: 'sk-preflight-only',
    });

    expect(result.latency_ms).toBe(42);
    expect(requestOf(fetchMock).url).toBe('/api/v1/admin/channels/preflight');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(requestBody(fetchMock)).toEqual({provider: 'deepseek', api_key: 'sk-preflight-only'});
  });

  it('管理模型列表返回八态、供应商原价、模型系数与平台价及可路由渠道', async () => {
    stubLocation('/ops/models');
    const fetchMock = stubFetch(200, [adminModel]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await listAdminModels();

    expect(result).toEqual([adminModel]);
    expect(requestOf(fetchMock).url).toBe('/api/v1/admin/models');
    expectTypeOf<AdminModel['state']>().toEqualTypeOf<
      | 'ready'
      | 'pending_config'
      | 'missing_channel'
      | 'missing_price'
      | 'price_incomplete'
      | 'missing_coefficient'
      | 'embedding_dimension_incomplete'
      | 'disabled'
    >();
    expectTypeOf<AdminModel['provider_price']>().toEqualTypeOf<
      import('../model').ProviderPriceView | null
    >();
  });

  it.each([
    ['deepseek-chat', 'deepseek-chat'],
    ['MiniMax/MiniMax-M4', 'MiniMax%2FMiniMax-M4'],
    ['dashscope/MiniMax/MiniMax-M4', 'dashscope%2FMiniMax%2FMiniMax-M4'],
    // 平台模型 ID「供应商/上游 ID」的常见形态：上游 ID 自带点号与冒号
    ['deepseek/deepseek-v4.1-flash:thinking', 'deepseek%2Fdeepseek-v4.1-flash%3Athinking'],
  ])('模型默认值更新以查询参数寻址「%s」，只提交两个业务字段', async (modelId, encoded) => {
    stubLocation('/ops/models');
    const fetchMock = stubFetch(200, adminModel);
    vi.stubGlobal('fetch', fetchMock);
    const defaults = {is_available: true, default_level: 'high'};

    await updateModelDefaults(modelId, defaults);

    expect(requestOf(fetchMock).url).toBe(`/api/v1/admin/models/defaults?model_id=${encoded}`);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PUT');
    expect(requestBody(fetchMock)).toEqual(defaults);
  });

  it.each([
    ['HTML 错误页', () => new Response('<html><body>Bad Request</body></html>', {status: 400})],
    ['空错误体', () => new Response(null, {status: 400})],
  ])('模型默认值更新返回%s：错误体无 detail/code/trace_id 时保留 HTTP 状态码供页面层展示', async (_label, respond) => {
    stubLocation('/ops/models');
    vi.stubGlobal('fetch', vi.fn(async () => respond()));

    const error = (await updateModelDefaults('dashscope/MiniMax/MiniMax-M4', {
      is_available: true,
      default_level: 'high',
    }).catch((e: unknown) => e)) as ApiRequestError;

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error.problem).toEqual({status: 400});
  });

  it('渠道模型更新与移除以查询参数寻址，含斜杠的平台模型 ID 完整保留', async () => {
    stubLocation('/ops/model/channels');
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'DELETE'
        ? new Response(null, {status: 204})
        : new Response(JSON.stringify(channel), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await updateChannelModel('ch1', 'deepseek/chat', {upstream_model_id: 'deepseek-reasoner'});
    await removeChannelModel('ch1', 'dashscope/MiniMax/MiniMax-M4');

    expect(requestOf(fetchMock, 0).url).toBe('/api/v1/admin/channels/ch1/models?model_id=deepseek%2Fchat');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('PATCH');
    expect(requestBody(fetchMock, 0)).toEqual({upstream_model_id: 'deepseek-reasoner'});
    expect(requestOf(fetchMock, 1).url).toBe(
      '/api/v1/admin/channels/ch1/models?model_id=dashscope%2FMiniMax%2FMiniMax-M4',
    );
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBeUndefined();
  });

  it.each([
    ['HTML 错误页', () => new Response('<html><body>Bad Request</body></html>', {status: 400})],
    ['空错误体', () => new Response(null, {status: 400})],
    [
      '框架默认错误 JSON',
      () =>
        new Response(
          JSON.stringify({
            timestamp: '2026-12-19T00:00:00Z',
            status: 400,
            error: 'Bad Request',
            path: '/api/v1/admin/channels/ch1/models',
          }),
          {status: 400, headers: {'Content-Type': 'application/json'}},
        ),
    ],
  ])('%s：错误体无 detail/code/trace_id 时仍保留 HTTP 状态码供页面层展示', async (_label, respond) => {
    stubLocation('/ops/model/channels');
    vi.stubGlobal('fetch', vi.fn(async () => respond()));

    const error = (await removeChannelModel('ch1', 'MiniMax/MiniMax-M4').catch(
      (e: unknown) => e,
    )) as ApiRequestError;

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error.problem).toEqual({status: 400});
  });

  it('供应商原价发布提交四维三态、思考模式输出价、阶梯与忙闲时段', async () => {
    stubLocation('/ops/models');
    const published = {id: 'ppv-2', model_id: 'deepseek-chat', rate_version: 2};
    const fetchMock = stubFetch(200, published);
    vi.stubGlobal('fetch', fetchMock);
    const body = {
      model_id: 'deepseek-chat',
      currency: 'USD',
      price_unit: '每百万 tokens',
      input_uncached_state: 'priced' as const,
      input_uncached_price: 2,
      cache_read_state: 'priced' as const,
      cache_read_price: 0.5,
      cache_write_state: 'declared_free' as const,
      cache_write_price: null,
      output_state: 'priced' as const,
      output_price: 8,
      thinking_output_price: 10,
      tiers: [{up_to_input_tokens: 1000, input_uncached_price: 1, cache_read_price: 0.2, cache_write_price: 1, output_price: 4}],
      time_bands: [{band_name: 'idle', band_start: '22:00', band_end: '06:00', weekdays: [1, 2, 3, 4, 5], input_uncached_price: 1, cache_read_price: 0.2, cache_write_price: 1, output_price: 4}],
    };

    await expect(publishProviderPrice(body)).resolves.toEqual(published);

    expect(requestOf(fetchMock).url).toBe('/api/v1/admin/provider-prices');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(requestBody(fetchMock)).toEqual(body);
  });

  it('套餐创建提交当前商品要素并可携带配置版本更新', async () => {
    stubLocation('/ops/plan');
    const fetchMock = stubFetch(200, plan);
    vi.stubGlobal('fetch', fetchMock);
    const body = {
      name: '个人月付',
      audience: 'personal' as const,
      price: 29.9,
      billing_cycle: 'monthly' as const,
      credits_included: 3000,
      bonus_credits: 300,
      validity_days: 365,
      seat_count: null,
      status: 'disabled' as const,
    };

    await createPlan(body);
    await updatePlan('pln1', {expected_config_version: 2, price: 39.9, status: 'active'});

    expect(requestOf(fetchMock, 0).url).toBe('/api/v1/admin/plans');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(requestBody(fetchMock, 0)).toEqual(body);
    expect(requestBody(fetchMock, 0)).not.toHaveProperty('code');
    expect(requestOf(fetchMock, 1).url).toBe('/api/v1/admin/plans/pln1');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PATCH');
    expect(requestBody(fetchMock, 1)).toEqual({expected_config_version: 2, price: 39.9, status: 'active'});
    expectTypeOf<NonNullable<Plan['price']>>().toEqualTypeOf<number>();
  });

  it('平台兑换比例读取含影响面，保存提交平台级比例', async () => {
    stubLocation('/ops/settings/billing');
    const info = {
      ratio: null,
      version: 0,
      updated_by: null,
      updated_at: null,
      affected: {
        models_to_republish: 2,
        models_pending_future: 1,
        derived_plans: 3,
        manual_plans: 1,
      },
    };
    const updated = {
      ratio: 800,
      version: 1,
      updated_by: 'op-1',
      updated_at: '2026-12-22T00:00:00Z',
      models_republished: ['deepseek/chat'],
      models_skipped: [{model_id: 'deepseek/pending', reason: 'pending_future_version'}],
      plans_rederived: 3,
      plans_manual_kept: 1,
    };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Response(JSON.stringify(updated), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          })
        : new Response(JSON.stringify(info), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const read = await getExchangeRatio();
    expect(read.affected.derived_plans).toBe(3);
    expect(requestOf(fetchMock, 0).url).toBe('/api/v1/admin/exchange-ratio');
    const saved = await updateExchangeRatio({ratio: 800});
    expect(saved.plans_rederived).toBe(3);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(requestBody(fetchMock, 1)).toEqual({ratio: 800});
  });

  it('平台用量画像读取与保存走独立端点，保存提交四组权重与期望版本', async () => {
    stubLocation('/ops/settings/billing');
    const profile = {
      input_weight: '0.600000',
      output_weight: '0.400000',
      cache_read_weight: '0.000000',
      cache_write_weight: '0.000000',
      version: 1,
      updated_by: 'system-seed',
      updated_at: '2026-12-22T00:00:00Z',
    };
    const updated = {
      input_weight: 0.5,
      output_weight: 0.5,
      cache_read_weight: 0,
      cache_write_weight: 0,
      version: 2,
      updated_by: 'op-1',
      updated_at: '2026-12-22T01:00:00Z',
    };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) =>
      init?.method === 'PUT'
        ? new Response(JSON.stringify(updated), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          })
        : new Response(JSON.stringify(profile), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
          }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const read = await getUsageProfile();
    expect(read.version).toBe(1);
    expect(requestOf(fetchMock, 0).url).toBe('/api/v1/admin/usage-profile');
    const saved = await updateUsageProfile({
      input_weight: 0.5,
      output_weight: 0.5,
      cache_read_weight: 0,
      cache_write_weight: 0,
      expected_version: 1,
    });
    expect(saved.version).toBe(2);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(requestBody(fetchMock, 1)).toEqual({
      input_weight: 0.5,
      output_weight: 0.5,
      cache_read_weight: 0,
      cache_write_weight: 0,
      expected_version: 1,
    });
    expectTypeOf<UsageProfileView['input_weight']>().toEqualTypeOf<number | string>();
  });

  it('模型平台价发布输入不含兑换比例字段（服务端读取平台当前设置）', () => {
    expectTypeOf<ModelPricePublishInput>().toEqualTypeOf<{
      model_id: string;
      coefficient: number;
      min_charge_credits: number;
      effective_from: string;
    }>();
  });

  it('公开组织套餐返回平铺当前配置', async () => {
    stubLocation('/ent/plan');
    const fetchMock = stubFetch(200, [publicPlan]);
    vi.stubGlobal('fetch', fetchMock);

    const result = await listPublicPlans('organization');

    expect(result).toEqual([publicPlan]);
    expect(requestOf(fetchMock).url).toBe('/api/v1/public/plans?audience=organization');
    expectTypeOf<PublicPlan['price']>().toEqualTypeOf<number>();
    expectTypeOf<PublicPlan['config_version']>().toEqualTypeOf<number>();
  });

  it('新下单提交套餐与配置版本且不携带席位或支付渠道', async () => {
    stubLocation('/ent/workspace');
    const fetchMock = stubFetch(201, {id: 'ord1', order_type: 'first', status: 'pending', amount: '99.00', out_trade_no: 'trade-1'});
    vi.stubGlobal('fetch', fetchMock);
    const body: CreateOrderInput = {
      plan_id: 'pln-org',
      config_version: 4,
      organization_name: '示例组织',
      credit_code: '91310000MA1EXAMPLE',
    };

    await createOrder(body);

    expect(requestOf(fetchMock).url).toBe('/api/v1/orders');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(requestBody(fetchMock)).toEqual(body);
    expectTypeOf<Extract<keyof CreateOrderInput, 'seats' | 'channel'>>().toEqualTypeOf<never>();
  });
});

describe('formatApiError', () => {
  it('status-0 网络异常只返回固定提示，不暴露凭证或异常原文', () => {
    const result = formatApiError(
      new ApiRequestError({
        status: 0,
        detail: '网络错误：request failed Authorization: Bearer sk-network-secret',
      }),
      '渠道创建失败，请检查填写内容后重试',
    );

    expect(result.detail).toBe('渠道创建失败，请检查填写内容后重试');
    expect(result.detail).not.toContain('sk-network-secret');
  });

  it('非安全白名单 5xx 隐藏原始 detail，但保留 trace_id 与错误码', () => {
    const result = formatApiError(
      new ApiRequestError({
        status: 502,
        code: 'INTERNAL_ERROR',
        title: 'Bad Gateway',
        detail: 'upstream raw response: api_key=sk-upstream-secret',
        trace_id: 'trace-502',
      }),
      '渠道保存失败，请稍后重试',
    );

    expect(result).toEqual({
      detail: '渠道保存失败，请稍后重试',
      code: 'INTERNAL_ERROR',
      traceId: 'trace-502',
    });
  });

  it('已登记且服务端脱敏的 5xx detail 可展示并保留 trace_id', () => {
    const result = formatApiError(
      new ApiRequestError({
        status: 503,
        code: 'EMAIL_SEND_FAILED',
        detail: '认证阶段失败，请检查发件凭证',
        trace_id: 'trace-mail',
      }),
      '邮件发送失败，请稍后重试',
    );

    expect(result).toEqual({
      detail: '认证阶段失败，请检查发件凭证',
      code: 'EMAIL_SEND_FAILED',
      traceId: 'trace-mail',
    });
  });

  it('4xx 校验详情与 trace_id 可展示', () => {
    const result = formatApiError(
      new ApiRequestError({
        status: 400,
        detail: '渠道 API 地址格式无效',
        trace_id: 'trace-400',
      }),
      '渠道保存失败，请稍后重试',
    );

    expect(result).toEqual({
      detail: '渠道 API 地址格式无效',
      traceId: 'trace-400',
    });
  });

  it('sanitizeApiError 移除 5xx 原文并保留诊断元数据', () => {
    const error = sanitizeApiError(
      new ApiRequestError({
        status: 502,
        code: 'INTERNAL_ERROR',
        detail: 'raw upstream detail: api_key=sk-sanitize-secret',
        trace_id: 'trace-sanitize-502',
      }),
      '请稍后重试',
    );

    expect(error.problem).toEqual({
      status: 502,
      code: 'INTERNAL_ERROR',
      detail: '请稍后重试',
      trace_id: 'trace-sanitize-502',
    });
    expect(error.message).not.toContain('sk-sanitize-secret');
  });
});

describe('会话域（双入口，console-ui.md §2）', () => {
  it('当前入口域由 URL 判定：/ops 前缀为运营域，其余为企业域', () => {
    expect(currentDomain('/ops/overview')).toBe('ops');
    expect(currentDomain('/ops')).toBe('ops');
    expect(currentDomain('/ops/login')).toBe('ops');
    expect(currentDomain('/ent')).toBe('user');
    expect(currentDomain('/ent/plan')).toBe('user');
    expect(currentDomain('/login')).toBe('user');
    expect(currentDomain('/')).toBe('user');
  });

  it('两域令牌分储互不串用：清一域不动另一域', () => {
    storeToken('tok-ops', 'ops');
    storeToken('tok-user', 'user');
    expect(accessToken('ops')).toBe('tok-ops');
    expect(accessToken('user')).toBe('tok-user');
    clearToken('ops');
    expect(accessToken('ops')).toBeNull();
    expect(accessToken('user')).toBe('tok-user');
  });

  it('运营域请求携带运营域令牌；401 只清运营域令牌并回运营入口登录页', async () => {
    const assign = stubLocation('/ops/capability-market');
    storeToken('tok-ops', 'ops');
    storeToken('tok-user', 'user');
    const fetchMock = stubFetch(401, {status: 401, code: 'AUTH_INVALID_CREDENTIALS'});
    vi.stubGlobal('fetch', fetchMock);
    await expect(request('/api/v1/admin/channels')).rejects.toBeInstanceOf(ApiRequestError);
    expect(requestOf(fetchMock).authorization).toBe('Bearer tok-ops');
    expect(accessToken('ops')).toBeNull();
    expect(accessToken('user')).toBe('tok-user');
    expect(assign).toHaveBeenCalledWith('/ops/login');
  });

  it('rawUnauthorized：以 401 表达业务否定的端点原样抛出问题体，不清令牌、不跳登录', async () => {
    const assign = stubLocation('/ops/overview');
    storeToken('tok-ops', 'ops');
    vi.stubGlobal(
      'fetch',
      stubFetch(401, {status: 401, code: 'AUTH_INVALID_CREDENTIALS', detail: '旧密码错误'}),
    );
    const error = (await request('/api/v1/admin/me/password', {
      method: 'PUT',
      body: {old_password: 'x', new_password: 'y'},
      rawUnauthorized: true,
    }).catch((e: unknown) => e)) as ApiRequestError;
    expect(error.problem.status).toBe(401);
    expect(error.problem.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect(error.problem.detail).toBe('旧密码错误');
    expect(accessToken('ops')).toBe('tok-ops');
    expect(assign).not.toHaveBeenCalled();
  });

  it('企业域请求只携带企业域令牌（运营域令牌不串用）', async () => {
    stubLocation('/ent');
    storeToken('tok-ops', 'ops');
    storeToken('tok-user', 'user');
    const fetchMock = stubFetch(200, {organization: null, role: null});
    vi.stubGlobal('fetch', fetchMock);
    await request('/api/v1/me/organization');
    expect(requestOf(fetchMock).authorization).toBe('Bearer tok-user');
  });
});
