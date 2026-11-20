// 会话：复用平台账号体系登录（POST /api/v1/auth/login/email）；operator 资格以服务端为准
// （登录后探测管理面端点，非 operator 403 即拒并提示）。

import {ApiRequestError, clearToken, request, storeToken} from './http';

export interface SessionInfo {
  accessToken: string;
}

export async function login(email: string, password: string): Promise<SessionInfo> {
  const result = await request<{access_token: string}>('/api/v1/auth/login/email', {
    method: 'POST',
    body: {email, password},
    token: null,
  });
  const token = result.access_token;
  // 服务端为准：探测 operator 面板端点，非 operator 403 拒绝进入（US-PLT-01 越权红线）
  try {
    await request('/api/v1/admin/audit-events?page=0&size=1', {token});
  } catch (e) {
    clearToken();
    if (e instanceof ApiRequestError && e.problem.status === 403) {
      // 服务端文案为准（ADMIN_FORBIDDEN），补管理端口径提示
      throw new ApiRequestError({
        status: 403,
        code: e.problem.code ?? 'ADMIN_FORBIDDEN',
        detail: `${e.problem.detail ?? '仅平台运营可访问管理端'}（该账号不是平台运营，无法进入管理端）`,
      });
    }
    throw e;
  }
  storeToken(token);
  return {accessToken: token};
}

export function logout() {
  clearToken();
  if (globalThis.location) {
    globalThis.location.assign('/login');
  }
}
