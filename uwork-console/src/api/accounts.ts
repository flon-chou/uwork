// 运营账号管理 API（US-PLT-18；§7.8/§7.10 登记端点直调——ADR-022 无契约层）。
// 管理端只接受运营入口会话（admin 会话域）：令牌由 HTTP 封装按当前所在域携带。

import {request} from './http';

export type AccountStatus = 'active' | 'locked' | 'disabled' | 'merged';

export type PlatformRole = 'none' | 'operator';

/** 运营账号列表行（元数据级，不含凭据）。 */
export interface AdminAccountRow {
  id: string;
  primary_email: string;
  display_name: string;
  status: AccountStatus;
  platform_role: PlatformRole;
  created_at: string;
}

export const listAdminAccounts = (query = '') =>
  request<{items: AdminAccountRow[]}>(
    `/api/v1/admin/accounts${query ? `?query=${encodeURIComponent(query)}` : ''}`,
  );

export const grantPlatformRole = (accountId: string) =>
  request<AdminAccountRow>(`/api/v1/admin/accounts/${accountId}/platform-role`, {method: 'POST'});

export const revokePlatformRole = (accountId: string) =>
  request<AdminAccountRow>(`/api/v1/admin/accounts/${accountId}/platform-role`, {method: 'DELETE'});

export const disableAccount = (accountId: string) =>
  request<AdminAccountRow>(`/api/v1/admin/accounts/${accountId}/disable`, {method: 'POST'});

export const restoreAccount = (accountId: string) =>
  request<AdminAccountRow>(`/api/v1/admin/accounts/${accountId}/restore`, {method: 'POST'});

/**
 * 运营改密（US-PLT-18）：即时生效；服务端最小闭环——当前会话不强制失效。
 * 旧密码错误由服务端以 401 AUTH_INVALID_CREDENTIALS 表达（软件设计 §7.8）：该 401 不是会话失效，
 * 须经 rawUnauthorized 原样抛出问题体，否则会被 HTTP 封装当作登录失效而清令牌跳登录页。
 */
export const changeMyPassword = (oldPassword: string, newPassword: string) =>
  request<{password_changed: boolean}>('/api/v1/admin/me/password', {
    method: 'PUT',
    body: {old_password: oldPassword, new_password: newPassword},
    rawUnauthorized: true,
  });
