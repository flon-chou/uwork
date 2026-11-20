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

export interface Plan {
  plan_id: string;
  code: string;
  audience: 'personal' | 'organization' | 'trial';
  status: 'draft' | 'published' | 'retired';
  versions: PlanVersion[];
}

export interface TrialMetrics {
  active_lots: number;
  granted_credits: number;
  granted_accounts: number;
}

export const listPlans = (audience?: string) =>
  request<Plan[]>(`/api/v1/admin/plans${audience ? `?audience=${audience}` : ''}`);

export const createPlan = (code: string, audience: string) =>
  request<Plan>('/api/v1/admin/plans', {method: 'POST', body: {code, audience}});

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
