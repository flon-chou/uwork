// 专家定义管理面 API（§4.9 登记端点；US-PLT-04 console 半边）。

import {request} from './http';

export interface ExpertVersion {
  expert_id: string;
  definition_version: number;
  definition_hash: string;
  status: 'draft' | 'published' | 'retired';
  published_at?: string | null;
  persona?: string;
  bindings?: unknown;
  permissions?: unknown;
  authorization_requirements?: unknown;
  team_config?: unknown;
}

export interface Expert {
  expert_id: string;
  kind: 'expert' | 'team';
  display_name: string;
  summary?: string | null;
  publisher: string;
  icon_url?: string | null;
  status: 'draft' | 'published' | 'retired';
  versions?: ExpertVersion[];
}

export interface DefinitionInput {
  persona: string;
  bindings?: unknown;
  permissions?: unknown;
  authorization_requirements?: unknown;
  team_config?: unknown;
}

export function listExperts(kind?: string): Promise<{items: Expert[]; total: number}> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return request(`/api/v1/admin/experts${query}`);
}

/** 管理面详情（§4.9 登记）：完整定义含人设/绑定/团队配置正文与版本历史摘要；列表保持摘要职责。 */
export function getExpert(expertId: string): Promise<Expert> {
  return request(`/api/v1/admin/experts/${expertId}`);
}

export function createExpert(
  body: {kind?: string; display_name: string; summary?: string; publisher: string} & DefinitionInput,
): Promise<Expert> {
  return request('/api/v1/admin/experts', {method: 'POST', body});
}

export function newDefinition(expertId: string, body: DefinitionInput): Promise<ExpertVersion> {
  return request(`/api/v1/admin/experts/${expertId}/definitions`, {method: 'PUT', body});
}

export function publishVersion(expertId: string, version: number): Promise<ExpertVersion> {
  return request(`/api/v1/admin/experts/${expertId}/versions/${version}/publish`, {method: 'POST'});
}

export function retireExpert(expertId: string): Promise<Expert> {
  return request(`/api/v1/admin/experts/${expertId}/retire`, {method: 'POST'});
}
