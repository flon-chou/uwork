// http 封装：RFC 9457 错误体解析（code/title/detail/trace_id）；401 清令牌并跳登录。

import {afterEach, describe, expect, it, vi} from 'vitest';
import {ApiRequestError, accessToken, request, storeToken} from '../http';

function stubFetch(status: number, body: unknown) {
  return vi.fn(async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: {'Content-Type': 'application/json'},
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('http.request', () => {
  it('成功响应直接返回资源 JSON（无包装层）', async () => {
    vi.stubGlobal('fetch', stubFetch(200, {id: 'ch1', name: 'primary'}));
    const result = await request<{id: string; name: string}>('/api/v1/admin/channels');
    expect(result).toEqual({id: 'ch1', name: 'primary'});
  });

  it('错误响应解析 RFC 9457 体并抛 ApiRequestError', async () => {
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
    const error = await request('/api/v1/admin/capabilities/x/versions/1/publish', {method: 'POST'}).catch(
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
    storeToken('stale-token');
    expect(accessToken()).toBe('stale-token');
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      writable: true,
      value: {pathname: '/catalog', assign},
    });
    vi.stubGlobal('fetch', stubFetch(401, {status: 401, code: 'AUTH_INVALID_CREDENTIALS'}));
    await expect(request('/api/v1/admin/channels')).rejects.toBeInstanceOf(ApiRequestError);
    expect(accessToken()).toBeNull();
    expect(assign).toHaveBeenCalledWith('/login');
  });

  it('403 不跳转（页面层提示无权限），错误体可读', async () => {
    const assign = vi.fn();
    Object.defineProperty(window, 'location', {
      writable: true,
      value: {pathname: '/catalog', assign},
    });
    vi.stubGlobal(
      'fetch',
      stubFetch(403, {status: 403, code: 'ADMIN_FORBIDDEN', detail: '仅平台运营可访问管理端'}),
    );
    const error = (await request('/api/v1/admin/channels').catch((e: unknown) => e)) as ApiRequestError;
    expect(error.problem.code).toBe('ADMIN_FORBIDDEN');
    expect(assign).not.toHaveBeenCalled();
  });
});
