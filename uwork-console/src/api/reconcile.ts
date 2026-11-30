// 对账只读封装（console-ui.md §7.1：概览禁新增后端聚合接口，前端补消费 T09 已登记 GET）。
// 仅只读：monthly/daily/hourly/unpaired 与轮次下钻；恢复/调整类 mutation 见对账页操作面（不在此封装）。

import {request} from './http';

export interface ReconcileMonthlyView {
  month: string;
  order_revenue: string;
  user_charged_credits: string;
  platform_covered_credits: string;
  upstream_cost: Array<{currency: string; cost: string}>;
  transition_grants_excluded_from_revenue: number;
}

export interface ReconcileDailyView {
  healthy: boolean;
  violations: string[];
  note?: string;
}

export interface ReconcileHourlyView {
  healthy: boolean;
  alerts: string[];
  frozen_subjects: Array<{owner_type: string; owner_id: string; version: number}>;
  note?: string;
}

export interface ReconcileUnpairedView {
  items: Array<{
    request_id: string;
    reply_id: string;
    owner_type: string;
    owner_id: string;
    model_id: string;
    created_at: string;
  }>;
  total: number;
  note?: string;
}

export const getReconcileMonthly = (month: string) =>
  request<ReconcileMonthlyView>(`/api/v1/admin/reconcile/monthly?month=${encodeURIComponent(month)}`);

export const getReconcileDaily = () =>
  request<ReconcileDailyView>('/api/v1/admin/reconcile/daily');

export const getReconcileHourly = () =>
  request<ReconcileHourlyView>('/api/v1/admin/reconcile/hourly');

export const getReconcileUnpaired = () =>
  request<ReconcileUnpairedView>('/api/v1/admin/reconcile/unpaired');
