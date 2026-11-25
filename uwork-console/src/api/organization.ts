// 企业管理域 API（阶段 4 T12；§7.8/§5.3/§5.9/§5.12/§8.8 Q-1 登记端点直调——ADR-022 无契约层）。

import {request} from './http';

export interface MyOrganization {
  organization: {id: string; name: string; status: string; credit_code: string | null} | null;
  role: 'owner' | 'admin' | 'member' | null;
  allowed_model_ids?: string[];
}

export interface OrganizationDetail {
  id: string;
  name: string;
  credit_code: string | null;
  status: string;
  seats: {total: number; active_used: number; pending_invitations: number};
}

export interface MemberRow {
  account_id: string;
  email: string;
  role: 'owner' | 'admin' | 'member';
  status: string;
  membership_version: number;
  joined_at: string | null;
  left_at: string | null;
}

export interface InvitationRow {
  id: string;
  invited_email: string;
  role: 'admin' | 'member';
  status: 'pending' | 'accepted' | 'expired' | 'revoked';
  expires_at: string;
  accepted_at: string | null;
}

export interface QuotaMemberRow {
  account_id: string;
  email: string;
  period: string;
  quota_credits: string;
  used_credits: string;
  remaining_credits: string;
}

export interface OrgPolicy {
  allowed_capability_ids: string[] | null;
  allowed_model_ids: string[] | null;
  custom_capability_disabled: boolean;
  max_concurrent_runs: number | null;
}

export interface OrgSpaceRow {
  id: string;
  name: string;
  status: 'active' | 'archived' | 'deleted';
  version: number;
  updated_at: string;
}

export interface OrgSubscription {
  id: string;
  status: string;
  plan_version_id: string;
  billing_cycle: string;
  price: string;
  seats: number;
  period_start: string;
  period_end: string;
  auto_renew: boolean;
  revision: number;
}

export interface OrderView {
  id: string;
  order_type: 'first' | 'renewal' | 'upgrade';
  status: string;
  amount: string;
  out_trade_no: string;
  code_url?: string;
  conflict_reason?: string | null;
}

export interface PublicPlanVersion {
  plan_id: string;
  plan_code?: string;
  versions: Array<{
    plan_version_id: string;
    version: number;
    price: number;
    currency: string;
    billing_cycle: string;
    credits_included: number;
    bonus_credits?: number;
    seat_count: number | null;
  }>;
}

export interface PublicPlan {
  plan_id: string;
  name: string;
  audience: 'personal' | 'organization' | 'trial';
  status: 'active' | 'disabled';
  price: number;
  currency: 'CNY';
  billing_cycle: 'one_time' | 'monthly' | 'yearly';
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  config_version: number;
}

export interface CreateOrderInput {
  plan_id: string;
  config_version: number;
  organization_name?: string;
  credit_code?: string;
}

export interface LegacyCreateOrderInput {
  plan_version_id: string;
  seats?: number;
  organization_name?: string;
  credit_code?: string;
}

export function fetchMyOrganization() {
  return request<MyOrganization>('/api/v1/me/organization');
}

export function fetchOrganization(orgId: string) {
  return request<OrganizationDetail>(`/api/v1/organizations/${orgId}`);
}

export function patchOrganization(orgId: string, body: {name?: string; credit_code?: string}) {
  return request<OrganizationDetail>(`/api/v1/organizations/${orgId}`, {method: 'PATCH', body});
}

export function fetchMembers(orgId: string) {
  return request<{members: MemberRow[]}>(`/api/v1/organizations/${orgId}/members`);
}

export function changeMemberRole(orgId: string, accountId: string, role: 'admin' | 'member') {
  return request(`/api/v1/organizations/${orgId}/members/${accountId}/role`, {
    method: 'PATCH',
    body: {role},
  });
}

export function removeMember(orgId: string, accountId: string) {
  return request(`/api/v1/organizations/${orgId}/members/${accountId}`, {method: 'DELETE'});
}

export function fetchInvitations(orgId: string) {
  return request<{invitations: InvitationRow[]}>(`/api/v1/organizations/${orgId}/invitations`);
}

export function createInvitation(orgId: string, email: string, role: 'admin' | 'member') {
  return request(`/api/v1/organizations/${orgId}/invitations`, {
    method: 'POST',
    body: {email, role},
  });
}

export function importInvitationsCsv(orgId: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  return request<{created: string[]; reused: string[]; already_member: string[]; failed: Array<{line: string; email: string; reason: string}>}>(
    `/api/v1/organizations/${orgId}/invitations`,
    {method: 'POST', rawBody: form},
  );
}

export function resendInvitation(orgId: string, address: string) {
  return request(`/api/v1/invitations/${address}/resend`, {method: 'POST', body: {}});
}

export function revokeInvitation(address: string) {
  return request(`/api/v1/invitations/${address}`, {method: 'DELETE'});
}

export function fetchQuotas(orgId: string, period?: string) {
  const suffix = period ? `?period=${encodeURIComponent(period)}` : '';
  return request<{period: string; members: QuotaMemberRow[]}>(
    `/api/v1/organizations/${orgId}/quota${suffix}`,
  );
}

export function setMemberQuota(
  orgId: string,
  accountId: string,
  quotaCredits: string,
  period?: string,
) {
  return request(`/api/v1/organizations/${orgId}/quota`, {
    method: 'PUT',
    body: {account_id: accountId, quota_credits: quotaCredits, ...(period ? {period} : {})},
  });
}

export function requestQuotaIncrease(orgId: string, reason: string) {
  return request(`/api/v1/organizations/${orgId}/quota/requests`, {
    method: 'POST',
    body: {reason},
  });
}

export function fetchPolicy(orgId: string) {
  return request<OrgPolicy>(`/api/v1/organizations/${orgId}/policy`);
}

export function updatePolicy(orgId: string, patch: Partial<OrgPolicy>) {
  return request<OrgPolicy>(`/api/v1/organizations/${orgId}/policy`, {
    method: 'PUT',
    body: patch,
  });
}

export function fetchSpaces(orgId: string, since?: string) {
  const suffix = since ? `?since=${encodeURIComponent(since)}` : '';
  return request<{spaces: OrgSpaceRow[]; next_cursor: string}>(
    `/api/v1/organizations/${orgId}/spaces${suffix}`,
  );
}

export function createSpace(orgId: string, name: string) {
  return request(`/api/v1/organizations/${orgId}/spaces`, {method: 'POST', body: {name}});
}

export function updateSpace(orgId: string, spaceId: string, body: {name?: string; archive?: boolean}) {
  return request(`/api/v1/organizations/${orgId}/spaces/${spaceId}`, {method: 'PATCH', body});
}

export function fetchSubscription(orgId: string) {
  return request<OrgSubscription>(`/api/v1/organizations/${orgId}/subscription`);
}

export function setAutoRenew(orgId: string, enabled: boolean) {
  return request(`/api/v1/organizations/${orgId}/subscription/auto-renew`, {
    method: 'PATCH',
    body: {enabled},
  });
}

export function cancelSubscription(orgId: string) {
  return request(`/api/v1/organizations/${orgId}/subscription/cancel`, {method: 'POST'});
}

export function createOrder(body: CreateOrderInput): Promise<OrderView>;
export function createOrder(body: LegacyCreateOrderInput): Promise<OrderView>;
export function createOrder(body: CreateOrderInput | LegacyCreateOrderInput) {
  return request<OrderView>('/api/v1/orders', {method: 'POST', body});
}

export function fetchOrder(orderId: string) {
  return request<OrderView>(`/api/v1/orders/${orderId}`);
}

export function fetchOrganizationPlans() {
  // 公开卡为裸数组（ADR-022 直调真源；版本行含 plan_version_id——整改 F-28）
  return request<PublicPlanVersion[]>('/api/v1/public/plans?audience=organization');
}

export function listPublicPlans(audience?: 'personal' | 'organization' | 'trial') {
  const suffix = audience ? `?audience=${encodeURIComponent(audience)}` : '';
  return request<PublicPlan[]>(`/api/v1/public/plans${suffix}`);
}
