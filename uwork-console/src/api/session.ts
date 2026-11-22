// 会话：复用平台账号体系登录（POST /api/v1/auth/login/email）；登录只验凭据——
// 域可见性按角色在 AdminLayout 探测（§5.1，整改 F-24），服务端 403 仍是权限边界。

import {clearToken, request, storeToken} from './http';

export interface SessionInfo {
  accessToken: string;
}

export async function login(email: string, password: string): Promise<SessionInfo> {
  const result = await request<{access_token: string}>('/api/v1/auth/login/email', {
    method: 'POST',
    body: {email, password},
    token: null,
  });
  storeToken(result.access_token);
  return {accessToken: result.access_token};
}

export function logout() {
  clearToken();
  if (globalThis.location) {
    globalThis.location.assign('/login');
  }
}
