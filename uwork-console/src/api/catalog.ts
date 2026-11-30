// 能力管理面 API（§3.17 登记；US-PLT-02/03 console 半边）。

import {request} from './http';

export type CapabilityKind = 'skill' | 'connector' | 'plugin';
export type CapabilityStatus = 'draft' | 'published' | 'retired';

export interface CapabilityVersion {
  id: string;
  capability_id: string;
  version: string;
  archive_sha256: string;
  archive_url: string;
  signature: string;
  status: CapabilityStatus;
  published_at?: string | null;
  created_at?: string | null;
  manifest?: {
    kind?: string;
    name?: string;
    version?: string;
    uwork_scan?: {verdict?: string; note?: string; entry_count?: number; uncompressed_bytes?: number};
  };
}

export interface Capability {
  capability_id: string;
  kind: CapabilityKind;
  publisher: string;
  display_name: string;
  summary?: string | null;
  status: CapabilityStatus;
  versions?: CapabilityVersion[];
}

export interface CapabilityList {
  items: Capability[];
  page: number;
  size: number;
  total: number;
}

export function listCapabilities(
  kind?: CapabilityKind,
  status?: CapabilityStatus,
  page = 0,
  size = 20,
): Promise<CapabilityList> {
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (status) params.set('status', status);
  if (page > 0) params.set('page', String(page));
  if (size !== 20) params.set('size', String(size));
  const query = params.toString();
  return request<CapabilityList>(`/api/v1/admin/capabilities${query ? '?' + query : ''}`);
}

export function createCapability(body: {
  kind: CapabilityKind;
  publisher: string;
  display_name: string;
  summary?: string;
}): Promise<Capability> {
  return request('/api/v1/admin/capabilities', {method: 'POST', body});
}

export function uploadVersion(
  capabilityId: string,
  version: string,
  file: File,
): Promise<CapabilityVersion> {
  const form = new FormData();
  form.append('version', version);
  form.append('file', file);
  return request(`/api/v1/admin/capabilities/${capabilityId}/versions`, {
    method: 'POST',
    rawBody: form,
  });
}

export function publishVersion(capabilityId: string, version: string): Promise<CapabilityVersion> {
  return request(`/api/v1/admin/capabilities/${capabilityId}/versions/${version}/publish`, {
    method: 'POST',
  });
}

export function retireVersion(capabilityId: string, version: string): Promise<CapabilityVersion> {
  return request(`/api/v1/admin/capabilities/${capabilityId}/versions/${version}/retire`, {
    method: 'POST',
  });
}

export function retireCapability(capabilityId: string): Promise<Capability> {
  return request(`/api/v1/admin/capabilities/${capabilityId}/retire`, {method: 'POST'});
}

/** 三分类错误码 → 运营文案（US-PLT-02 解析三分类）。 */
export function capabilityErrorText(code?: string, detail?: string): string {
  switch (code) {
    case 'CAPABILITY_MANIFEST_MISSING':
      return '解析失败（缺清单）：制品缺少根目录清单 manifest.json';
    case 'CAPABILITY_MANIFEST_INVALID':
      return `解析失败（字段非法）：${detail ?? '清单字段不满足 schema'}`;
    case 'CAPABILITY_SYMLINK_FOUND':
      return `解析失败（含符号链接）：${detail ?? '制品内含符号链接，拒绝上架'}`;
    case 'CAPABILITY_VERSION_EXISTS':
      return `同版本重复发布被拒（版本不可变）：${detail ?? ''}`;
    case 'CAPABILITY_NOT_FOUND':
      return '能力或版本不存在（或未发布）';
    default:
      return detail ?? '操作失败';
  }
}
