// 统一 HTTP 封装：RFC 9457 错误体解析（{type,title,status,code,detail,trace_id}）；
// 401 跳当前入口域的登录页、403 抛无权限错误（页面层提示）——成功响应直接返回资源 JSON
//（ADR-022，无包装层）。令牌按入口域分储携带（console-ui.md §2 双入口：企业域 user／运营域 ops）。

export interface ApiProblem {
  type?: string;
  title?: string;
  status: number;
  code?: string;
  detail?: string;
  trace_id?: string;
  /** 邮件诊断等端点扩展的脱敏阶段与重试判定；其他端点可省略。 */
  stage?: string;
  retryable?: boolean;
}

export class ApiRequestError extends Error {
  readonly problem: ApiProblem;

  constructor(problem: ApiProblem) {
    super(problem.detail || problem.title || `HTTP ${problem.status}`);
    this.name = 'ApiRequestError';
    this.problem = problem;
  }
}

export interface FormattedApiError {
  detail: string;
  code?: string;
  traceId?: string;
}

// 仅允许服务端已保证脱敏的 5xx 错误码展示 detail；其余 5xx 可能含运行时原文。
const SAFE_5XX_DETAIL_CODES = new Set(['EMAIL_SEND_FAILED']);

/** 统一安全错误文案：4xx 保留业务详情，status-0 与非安全白名单 5xx 只展示固定提示。 */
export function formatApiError(error: unknown, fallback: string): FormattedApiError {
  if (!(error instanceof ApiRequestError)) {
    return {detail: fallback};
  }
  const {problem} = error;
  const canShowDetail =
    (problem.status >= 400 && problem.status < 500) ||
    (problem.status >= 500 &&
      problem.code !== undefined &&
      SAFE_5XX_DETAIL_CODES.has(problem.code));
  return {
    detail: canShowDetail ? problem.detail || problem.title || fallback : fallback,
    ...(problem.code ? {code: problem.code} : {}),
    ...(problem.trace_id ? {traceId: problem.trace_id} : {}),
  };
}

/** 抛出前去除不可信原文，确保 ConfirmChange 等下游只收到已脱敏错误。 */
export function sanitizeApiError(error: unknown, fallback: string): ApiRequestError {
  const formatted = formatApiError(error, fallback);
  return new ApiRequestError({
    status: error instanceof ApiRequestError ? error.problem.status : 0,
    detail: formatted.detail,
    ...(formatted.code ? {code: formatted.code} : {}),
    ...(formatted.traceId ? {trace_id: formatted.traceId} : {}),
  });
}

/** 入口域：user=企业入口（公共登录方式签发），ops=运营入口（运营登录端点签发）。 */
export type SessionDomain = 'user' | 'ops';

/** 会话域 → 令牌存储键（两域分储互不串用）。 */
const TOKEN_KEYS: Record<SessionDomain, string> = {
  user: 'console_access_token',
  ops: 'console_ops_access_token',
};

/** 当前入口域：URL 落 /ops 前缀即运营域，其余为企业域。 */
export function currentDomain(
  pathname: string | undefined = globalThis.location?.pathname,
): SessionDomain {
  return pathname === '/ops' || (pathname !== undefined && pathname.startsWith('/ops/'))
    ? 'ops'
    : 'user';
}

/** 入口域对应的登录页路径。 */
export function loginPath(domain: SessionDomain): string {
  return domain === 'ops' ? '/ops/login' : '/login';
}

export function accessToken(domain: SessionDomain = currentDomain()): string | null {
  return globalThis.localStorage?.getItem(TOKEN_KEYS[domain]) ?? null;
}

export function storeToken(token: string, domain: SessionDomain = currentDomain()) {
  globalThis.localStorage?.setItem(TOKEN_KEYS[domain], token);
}

export function clearToken(domain: SessionDomain = currentDomain()) {
  globalThis.localStorage?.removeItem(TOKEN_KEYS[domain]);
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** 登录态令牌；不传则读当前入口域的会话存储 */
  token?: string | null;
  /** 文件上传等原始体 */
  rawBody?: BodyInit;
  /** 自定义请求头（如第三方同步/导入的 Idempotency-Key，§3.17） */
  headers?: Record<string, string>;
  /**
   * 401 不按「会话失效」处理：不清令牌、不跳登录，把服务端问题体原样抛给调用方。
   * 仅用于自身以 401 表达业务否定的端点（如运营改密的旧密码错误，软件设计 §7.8）。
   */
  rawUnauthorized?: boolean;
}

export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const domain = currentDomain();
  const token = options.token === undefined ? accessToken(domain) : options.token;
  const headers: Record<string, string> = {...options.headers};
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
  if (response.status === 401 && token && !options.rawUnauthorized) {
    // 登录态调用失效：清当前域令牌并回对应入口登录页（两域分储，另一域令牌不动）；
    // 无令牌调用（登录/公开面）与显式 rawUnauthorized 的调用按普通错误体解析
    clearToken(domain);
    const target = loginPath(domain);
    if (globalThis.location && globalThis.location.pathname !== target) {
      globalThis.location.assign(target);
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
        stage: typeof parsed['stage'] === 'string' ? (parsed['stage'] as string) : undefined,
        retryable: typeof parsed['retryable'] === 'boolean' ? (parsed['retryable'] as boolean) : undefined,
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
