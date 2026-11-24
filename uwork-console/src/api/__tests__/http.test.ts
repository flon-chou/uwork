// http 封装：RFC 9457 错误体解析（code/title/detail/trace_id）；401 清当前域令牌并跳对应入口登录页；
// 双入口会话域（console-ui.md §2）：两域令牌分储互不串用、按当前所在域携带。

import {afterEach, describe, expect, it, vi} from 'vitest';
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
    stubLocation('/ops/catalog');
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
        detail: 'retry_policy.timeout_ms 必须是整数',
        trace_id: 'trace-400',
      }),
      '渠道保存失败，请稍后重试',
    );

    expect(result).toEqual({
      detail: 'retry_policy.timeout_ms 必须是整数',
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
    const assign = stubLocation('/ops/catalog');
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
