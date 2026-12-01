// 能力分类字典 API（§3.17 登记；平台级三域共用，console 自持类型 ADR-022）。
// 读面只返回 published；维护面全量含 unpublished＋reference_count（平台运营专属）。

import {request} from './http';
import type {CapabilityKind} from './catalog';

export type {CapabilityKind};

/** 能力分类字典条目（只读消费方禁硬编码兜底类目）。 */
export interface CapabilityCategory {
  code: string;
  label: string;
  description?: string | null;
  applies_to: CapabilityKind[];
  sort_order: number;
  status: 'published' | 'unpublished';
  /** 被引用能力数（仅维护面读面返回）。 */
  reference_count?: number;
}

/** 新建/编辑请求体（code 仅新建必填；编辑以路径为准且不可改）。 */
export interface CapabilityCategoryPayload {
  code?: string;
  label: string;
  description?: string;
  applies_to: CapabilityKind[];
  sort_order?: number;
}

const BASE = '/api/v1/admin/capability-categories';

/** 字典读面：仅 published；appliesTo 可选按能力类型过滤。 */
export function listCategories(appliesTo?: CapabilityKind): Promise<CapabilityCategory[]> {
  const query = appliesTo ? `?appliesTo=${encodeURIComponent(appliesTo)}` : '';
  return request<CapabilityCategory[]>(`${BASE}${query}`);
}

/** 维护面读面：全量含 unpublished＋reference_count。 */
export function manageCategories(): Promise<CapabilityCategory[]> {
  return request<CapabilityCategory[]>(`${BASE}/manage`);
}

export function createCategory(payload: CapabilityCategoryPayload): Promise<CapabilityCategory> {
  return request(BASE, {method: 'POST', body: payload});
}

export function updateCategory(
  code: string,
  payload: CapabilityCategoryPayload,
): Promise<CapabilityCategory> {
  return request(`${BASE}/${encodeURIComponent(code)}`, {method: 'PUT', body: payload});
}

/** 逻辑下架（禁硬删；存量持有 code 仍可解名）。 */
export function delistCategory(code: string): Promise<CapabilityCategory> {
  return request(`${BASE}/${encodeURIComponent(code)}`, {method: 'DELETE'});
}

export function restoreCategory(code: string): Promise<CapabilityCategory> {
  return request(`${BASE}/${encodeURIComponent(code)}/restore`, {method: 'POST'});
}