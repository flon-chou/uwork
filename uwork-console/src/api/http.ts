// 统一 HTTP 封装：RFC 9457 错误体解析（{type,title,status,code,detail,trace_id}）；
// 401 跳登录、403 抛无权限错误（页面层提示）——成功响应直接返回资源 JSON（ADR-022，无包装层）。

export interface ApiProblem {
  type?: string;
  title?: string;
  status: number;
  code?: string;
  detail?: string;
  trace_id?: string;
}

export class ApiRequestError extends Error {
  readonly problem: ApiProblem;

  constructor(problem: ApiProblem) {
    super(problem.detail || problem.title || `HTTP ${problem.status}`);
    this.name = 'ApiRequestError';
    this.problem = problem;
  }
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** 登录态令牌；不传则读会话存储 */
  token?: string | null;
  /** 文件上传等原始体 */
  rawBody?: BodyInit;
}

export function accessToken(): string | null {
  return globalThis.localStorage?.getItem('console_access_token') ?? null;
}

export function storeToken(token: string) {
  globalThis.localStorage?.setItem('console_access_token', token);
}

export function clearToken() {
  globalThis.localStorage?.removeItem('console_access_token');
}

export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = options.token === undefined ? accessToken() : options.token;
  const headers: Record<string, string> = {};
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  let body: BodyInit | undefined;
  if (options.rawBody !== undefined) {
    body = options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  let response: Response;
  try {
    response = await fetch(path, {method: options.method ?? 'GET', headers, body});
  } catch (e) {
    throw new ApiRequestError({status: 0, detail: `网络错误：${String(e)}`});
  }
  if (response.status === 401 && token) {
    // 登录态调用失效：清令牌并回登录页；无令牌调用（登录/公开面）按普通错误体解析
    clearToken();
    if (globalThis.location && globalThis.location.pathname !== '/login') {
      globalThis.location.assign('/login');
    }
    throw new ApiRequestError({status: 401, code: 'AUTH_INVALID_CREDENTIALS', detail: '登录已失效，请重新登录'});
  }
  if (!response.ok) {
    let problem: ApiProblem = {status: response.status};
    try {
      const parsed = (await response.json()) as Record<string, unknown>;
      problem = {
        type: typeof parsed['type'] === 'string' ? (parsed['type'] as string) : undefined,
        title: typeof parsed['title'] === 'string' ? (parsed['title'] as string) : undefined,
        status: typeof parsed['status'] === 'number' ? (parsed['status'] as number) : response.status,
        code: typeof parsed['code'] === 'string' ? (parsed['code'] as string) : undefined,
        detail: typeof parsed['detail'] === 'string' ? (parsed['detail'] as string) : undefined,
        trace_id: typeof parsed['trace_id'] === 'string' ? (parsed['trace_id'] as string) : undefined,
      };
    } catch {
      // 非 JSON 错误体：保留状态码
    }
    throw new ApiRequestError(problem);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}
