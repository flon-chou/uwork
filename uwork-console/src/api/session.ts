// 会话：双入口各自登录（console-ui.md §2；软件设计 §7.10）——企业入口走公共登录方式（签发 user
// 会话域），运营入口走独立运营登录端点（签发 admin 会话域，非 operator 服务端 403）；两域令牌
// 分储互不串用。入口域门控只是呈现层，服务端鉴权（角色＋会话域）仍是权限边界。

import {clearToken, currentDomain, loginPath, request, storeToken} from './http';
import type {SessionDomain} from './http';

export interface SessionInfo {
  accessToken: string;
}

/** 企业入口登录（`/login`）：POST /api/v1/auth/login/email，落企业域令牌。 */
export async function loginUser(email: string, password: string): Promise<SessionInfo> {
  const result = await request<{access_token: string}>('/api/v1/auth/login/email', {
    method: 'POST',
    body: {email, password},
    token: null,
  });
  storeToken(result.access_token, 'user');
  return {accessToken: result.access_token};
}

/** 运营入口登录（`/ops/login`）：POST /api/v1/admin/auth/login，落运营域令牌。 */
export async function loginOps(email: string, password: string): Promise<SessionInfo> {
  const result = await request<{access_token: string}>('/api/v1/admin/auth/login', {
    method: 'POST',
    body: {email, password},
    token: null,
  });
  storeToken(result.access_token, 'ops');
  return {accessToken: result.access_token};
}

/** 退出当前入口域：清本域令牌并回对应入口登录页（另一域令牌不动）。 */
export function logout(domain: SessionDomain = currentDomain()) {
  clearToken(domain);
  if (globalThis.location) {
    globalThis.location.assign(loginPath(domain));
  }
}
