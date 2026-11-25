// 套餐管理面 API（§5.3 Q-1 登记；US-PLT-09/10 console 半边）。

import {request} from './http';

export interface PlanLimit {
  limit_key: string;
  limit_value: number;
}

export interface PlanVersion {
  plan_id: string;
  version: number;
  price: number;
  currency: string;
  billing_cycle: 'one_time' | 'monthly' | 'yearly';
  credits_included: number;
  bonus_credits?: number;
  validity_days?: number | null;
  seat_count?: number | null;
  status: 'draft' | 'published' | 'retired';
  published_at?: string | null;
  limits: PlanLimit[];
}

export type PlanAudience = 'personal' | 'organization' | 'trial';
export type PlanStatus = 'active' | 'disabled';
export type PlanBillingCycle = 'one_time' | 'monthly' | 'yearly';

export interface Plan {
  plan_id: string;
  code: string;
  name?: string;
  audience: PlanAudience;
  status: PlanStatus | 'draft' | 'published' | 'retired';
  price?: number;
  currency?: 'CNY';
  billing_cycle?: PlanBillingCycle;
  credits_included?: number;
  bonus_credits?: number;
  validity_days?: number | null;
  seat_count?: number | null;
  config_version?: number;
  versions: PlanVersion[];
}

export interface PlanCreateInput {
  name: string;
  audience: PlanAudience;
  price: number;
  billing_cycle: PlanBillingCycle;
  credits_included: number;
  bonus_credits?: number;
  validity_days?: number | null;
  seat_count?: number | null;
  status?: PlanStatus;
}

export interface PlanPatchRequest {
  expected_config_version: number;
  name?: string;
  price?: number;
  billing_cycle?: PlanBillingCycle;
  credits_included?: number;
  bonus_credits?: number;
  validity_days?: number | null;
  seat_count?: number | null;
  status?: PlanStatus;
}

export interface TrialMetrics {
  active_lots: number;
  granted_credits: number;
  granted_accounts: number;
}

export const listPlans = (audience?: string) =>
  request<Plan[]>(`/api/v1/admin/plans${audience ? `?audience=${encodeURIComponent(audience)}` : ''}`);

export function createPlan(body: PlanCreateInput): Promise<Plan>;
export function createPlan(code: string, audience: string): Promise<Plan>;
export function createPlan(bodyOrCode: PlanCreateInput | string, audience?: string) {
  const body =
    typeof bodyOrCode === 'string'
      ? {code: bodyOrCode, audience}
      : bodyOrCode;
  return request<Plan>('/api/v1/admin/plans', {method: 'POST', body});
}

export const updatePlan = (planId: string, body: PlanPatchRequest) =>
  request<Plan>(`/api/v1/admin/plans/${encodeURIComponent(planId)}`, {method: 'PATCH', body});

export const createPlanVersion = (
  planId: string,
  body: {
    version: number;
    price: number;
    billing_cycle?: string;
    credits_included: number;
    bonus_credits?: number;
    validity_days?: number;
    seat_count?: number;
    limits?: PlanLimit[];
  },
) => request<PlanVersion>(`/api/v1/admin/plans/${planId}/versions`, {method: 'POST', body});

export const publishPlanVersion = (planId: string, version: number) =>
  request<PlanVersion>(`/api/v1/admin/plans/${planId}/versions/${version}/publish`, {method: 'POST'});

export const retirePlanVersion = (planId: string, version: number) =>
  request<PlanVersion>(`/api/v1/admin/plans/${planId}/versions/${version}/retire`, {method: 'POST'});

export const retirePlan = (planId: string) =>
  request<Plan>(`/api/v1/admin/plans/${planId}/retire`, {method: 'POST'});

export const getTrialMetrics = () =>
  request<TrialMetrics>('/api/v1/admin/trial-metrics');
