import {request} from './http';

export type PlanAudience = 'personal' | 'organization' | 'trial';
export type PlanStatus = 'active' | 'disabled';
export type PlanBillingCycle = 'one_time' | 'monthly' | 'yearly';
export type PlanCreditSource = 'derived' | 'manual';

export interface Plan {
  plan_id: string;
  code: string;
  name: string;
  audience: PlanAudience;
  status: PlanStatus;
  price: number;
  currency: 'CNY';
  billing_cycle: PlanBillingCycle;
  credits_included: number;
  credits_source: PlanCreditSource;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  config_version: number;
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

export const listPlans = (audience?: PlanAudience) =>
  request<Plan[]>(`/api/v1/admin/plans${audience ? `?audience=${encodeURIComponent(audience)}` : ''}`);

export const createPlan = (body: PlanCreateInput) =>
  request<Plan>('/api/v1/admin/plans', {method: 'POST', body});

export const updatePlan = (planId: string, body: PlanPatchRequest) =>
  request<Plan>(`/api/v1/admin/plans/${encodeURIComponent(planId)}`, {method: 'PATCH', body});

export const getTrialMetrics = () =>
  request<TrialMetrics>('/api/v1/admin/trial-metrics');
