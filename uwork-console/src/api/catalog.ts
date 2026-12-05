// 能力管理面 API（§3.17 登记；US-PLT-02/03 console 半边）。

import {ApiRequestError, accessToken, request} from './http';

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
  /** 根清单唯一为 capability.json（§3.17 能力包唯一契约）；API 字段名 capability_json。 */
  capability_json?: {
    capability_id?: string;
    kind?: string;
    version?: string;
    display_name?: string;
    icon_key?: string;
    source?: {type?: string; external_id?: string; url?: string; license?: string};
    uwork_scan?: {verdict?: string; note?: string; entry_count?: number; uncompressed_bytes?: number};
  };
}

/** 能力级来源真源（§3.17「图标与来源」；手工创建 manual＋空）。 */
export interface CapabilitySource {
  source_type?: 'manual' | 'skillhub' | 'modelscope' | 'mcp' | 'openapi' | null;
  source_external_id?: string | null;
  source_url?: string | null;
  source_license?: string | null;
  upstream_version?: string | null;
  last_synced_at?: string | null;
}

export interface Capability extends CapabilitySource {
  capability_id: string;
  kind: CapabilityKind;
  publisher: string;
  display_name: string;
  summary?: string | null;
  status: CapabilityStatus;
  /** 能力级图标键（V15；只命中本地动态注册表，禁远程 URL）。 */
  icon_key?: string | null;
  /** 分类字典 code（V13 新增列；空＝未分类）。 */
  category_code?: string | null;
  /** 「需授权」标记（仅连接器：connector.json 的 key_ref 清单非空；服务端上传扫描落列）。 */
  requires_credential?: boolean;
  versions?: CapabilityVersion[];
}

export interface CapabilityList {
  items: Capability[];
  page: number;
  size: number;
  total: number;
}

/** 列表筛选（§3.17：keyword/source/category/sort(latest|name)，默认 latest）。 */
export interface CapabilityListFilters {
  keyword?: string;
  source?: string;
  category?: string;
  sort?: 'latest' | 'name';
}

export function listCapabilities(
  kind?: CapabilityKind,
  status?: CapabilityStatus,
  page = 0,
  size = 20,
  filters: CapabilityListFilters = {},
): Promise<CapabilityList> {
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (status) params.set('status', status);
  if (filters.keyword) params.set('keyword', filters.keyword);
  if (filters.source) params.set('source', filters.source);
  if (filters.category) params.set('category', filters.category);
  if (filters.sort && filters.sort !== 'latest') params.set('sort', filters.sort);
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

// ---- 版本入口内容读（§3.17 C1，2026-12-04）：固定入口文件，不接受 path 参数（D3） ----

/** 版本入口内容（skill→SKILL.md、connector→connector.json、plugin→plugin.json）。 */
export interface CapabilityVersionContent {
  capability_id: string;
  version: string;
  kind: CapabilityKind;
  entry_file: string;
  content: string;
  /** 入口文件完整字节数；content 为不超过 256KB 的 UTF-8 前缀。 */
  size: number;
  /** 超上限截断标记（仅前缀返回）。 */
  truncated: boolean;
}

export function readVersionContent(
  capabilityId: string,
  version: string,
): Promise<CapabilityVersionContent> {
  return request(
    `/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/versions/${encodeURIComponent(version)}/content`,
  );
}

/** 能力删除结果（§3.17 DELETE，D3）：行/版本/制品清除；warnings 为制品或工作区清理失败项。 */
export interface CapabilityDeleteResult {
  capability_id: string;
  deleted: boolean;
  versions_deleted: number;
  warnings?: string[];
}

/** 能力删除（纯草稿或已下架可物理删；含已发布版本须先下架，409 CAPABILITY_DELETE_STATE_INVALID）。 */
export function deleteCapability(capabilityId: string): Promise<CapabilityDeleteResult> {
  return request(`/api/v1/admin/capabilities/${capabilityId}`, {method: 'DELETE'});
}

/** 三分类错误码 → 运营文案（US-PLT-02 解析三分类）。 */
export function capabilityErrorText(code?: string, detail?: string): string {
  switch (code) {
    case 'CAPABILITY_MANIFEST_MISSING':
      return '解析失败（缺清单）：制品缺少根目录清单 capability.json';
    case 'CAPABILITY_MANIFEST_INVALID':
      return `解析失败（字段非法）：${detail ?? '清单字段不满足 schema'}`;
    case 'CAPABILITY_SYMLINK_FOUND':
      return `解析失败（含符号链接）：${detail ?? '制品内含符号链接，拒绝上架'}`;
    case 'CAPABILITY_VERSION_EXISTS':
      return `同版本重复发布被拒（版本不可变）：${detail ?? ''}`;
    case 'CAPABILITY_NOT_FOUND':
      return '能力或版本不存在（或未发布）';
    case 'CAPABILITY_STAGING_NOT_FOUND':
      return '上传暂存已失效或已消费，请重新上传';
    case 'CAPABILITY_DRAFT_NOT_FOUND':
      return '技能草稿工作区不存在或已清理';
    case 'CAPABILITY_DRAFT_PATH_INVALID':
      return `草稿文件路径或类型非法：${detail ?? '拒绝路径越界与白名单外扩展名'}`;
    case 'CAPABILITY_DRAFT_STATE_INVALID':
      return `草稿状态不符：${detail ?? '已发布能力须先 revert，非草稿不可发布'}`;
    case 'CAPABILITY_SKILL_MD_INVALID':
      return `SKILL.md 非法：${detail ?? '缺 frontmatter 或 name 非法'}`;
    case 'CAPABILITY_CATEGORY_INVALID':
      return `分类非法：${detail ?? '分类不存在、未启用或不适用于该能力类型'}`;
    case 'CAPABILITY_DELETE_STATE_INVALID':
      return '能力含已发布版本，须先下架再删除';
    case 'CAPABILITY_ICON_KEY_INVALID':
      return '图标键不在本地图标注册表（禁远程 URL）';
    case 'CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE':
      return '第三方来源不可用，请稍后重试';
    case 'CAPABILITY_EXTERNAL_ITEM_NOT_FOUND':
      return '外部条目不存在';
    case 'CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED':
      return '条目缺可导入连接配置或形态不受支持（hosted-only 禁选）';
    case 'CAPABILITY_EXTERNAL_DUPLICATE':
      return '名称已存在（同类型/发布者/展示名唯一，重复导入拒绝覆盖）';
    case 'CAPABILITY_EXTERNAL_IMPORT_FAILED':
      return `第三方导入失败：${detail ?? ''}`;
    case 'CAPABILITY_CONNECTOR_CONFIG_INVALID':
      return `连接器配置非法：${detail ?? ''}`;
    case 'CAPABILITY_IDEMPOTENCY_CONFLICT':
      return '同一幂等键对应不同请求，请更换 Idempotency-Key';
    case 'CAPABILITY_IMPORT_IN_PROGRESS':
      return '同一幂等请求仍在处理中，请稍后查看结果';
    default:
      return detail ?? '操作失败';
  }
}

// ---- 插件两阶段上传 API（§3.17 plugins/upload、plugins/confirm，2026-12-02） ----

/** 插件包根清单（capability.json 规范化＋uwork_scan 节；能力包唯一契约）。 */
export interface PluginManifest {
  capability_id?: string;
  kind?: string;
  version?: string;
  display_name?: string;
  icon_key?: string;
  source?: {type?: string; external_id?: string; url?: string; license?: string};
  permissions?: string[];
  uwork_scan?: {verdict?: string; note?: string; entry_count?: number; uncompressed_bytes?: number};
  [key: string]: unknown;
}

/** plugin.json 组件绑定声明（skills[]/connectors[] 元素）。 */
export interface PluginComponentBinding {
  capability_id?: string | null;
  version?: string | null;
  path?: string | null;
  compat_range?: string | null;
}

/** 阶段一解析结果（确认页预览：清单/条目数/解压大小/扫描结论/组件绑定）。 */
export interface PluginParseResult {
  manifest: PluginManifest;
  entry_count: number;
  uncompressed_bytes: number;
  scan_verdict: string;
  components: {skills: PluginComponentBinding[]; connectors: PluginComponentBinding[]};
}

/** 命中的既有能力投影（确认页沿用态；publisher 等身份信息以既有行为准）。 */
export interface PluginExistingCapability {
  capability_id: string;
  publisher: string;
  display_name: string;
  summary?: string | null;
  status: CapabilityStatus;
  icon_key?: string | null;
  category_code?: string | null;
  versions: Array<{version: string; status: CapabilityStatus}>;
}

export interface PluginUploadStaging {
  staging_key: string;
  parse_result: PluginParseResult;
  existing_capability: PluginExistingCapability | null;
}

/** 阶段一：zip 扫描解析预览＋暂存（不落库）。 */
export function uploadPluginZip(file: Blob, filename: string): Promise<PluginUploadStaging> {
  const form = new FormData();
  form.append('file', file, filename);
  return request('/api/v1/admin/capabilities/plugins/upload', {method: 'POST', rawBody: form});
}

/** 阶段二：补录发布者/分类/展示字段后建能力＋draft 版本（同版本非草稿拒 CAPABILITY_VERSION_EXISTS）。 */
export function confirmPluginUpload(body: {
  staging_key: string;
  publisher: string;
  category_code?: string | null;
  display_name?: string | null;
  summary?: string | null;
  /** 2026-12-04 R4：携带即改（空串＝清除），未携带＝沿用既有。 */
  icon_key?: string | null;
}): Promise<{
  capability_id: string;
  version: string;
  status: string;
  replaced_draft_version: boolean;
}> {
  return request('/api/v1/admin/capabilities/plugins/confirm', {method: 'POST', body});
}

/** 编辑信息（§3.17 PUT info）：仅能力级展示字段；身份锚点禁改（服务端强制）。 */
export function updateCapabilityInfo(
  capabilityId: string,
  body: {
    display_name: string;
    summary?: string | null;
    category_code?: string | null;
    /** D5：携带即改图标（空串＝清除）；未携带不改。 */
    icon_key?: string | null;
  },
): Promise<Capability> {
  return request(`/api/v1/admin/capabilities/${capabilityId}/info`, {method: 'PUT', body});
}

// ---- 第三方来源 API（§3.17 目标契约；全部经服务端代理，前端不直连外部域名） ----

export type ExternalSource = 'skillhub' | 'modelscope';

export interface ExternalSkillItem {
  source: ExternalSource;
  external_id: string;
  display_name: string;
  publisher?: string | null;
  version?: string | null;
  summary?: string | null;
  license?: string | null;
  icon_key?: string | null;
  exists: boolean;
  /** 上游下载/安装量（§3.17 目录行元信息；缺省 0）。 */
  downloads?: number;
  /** 上游图标地址非空（未登记条目据此走浏览代理取图；2026-12-05 裁定）。 */
  has_upstream_icon?: boolean;
}

export interface ExternalSkillSearchResult {
  source: ExternalSource;
  keyword: string;
  page: number;
  total: number;
  items: ExternalSkillItem[];
}

export interface ExternalSkillPreview {
  source: ExternalSource;
  external_id: string;
  display_name: string;
  publisher?: string | null;
  version?: string | null;
  license?: string | null;
  icon_key?: string | null;
  skill_md?: string;
  raw_source?: Record<string, unknown>;
}

export interface ExternalMcpItem {
  publisher: string;
  display_name?: string | null;
  summary?: string | null;
  license?: string | null;
  icon_key?: string | null;
  env_keys?: string[];
  tool_count?: number;
  config_available: boolean;
  exists: boolean;
  /** 上游 CallVolume（§3.17 目录行元信息；缺省 0）。 */
  call_count?: number;
  /** 上游图标地址非空（未登记条目据此走浏览代理取图；2026-12-05 裁定）。 */
  has_upstream_icon?: boolean;
}

export interface ExternalMcpSearchResult {
  keyword: string;
  page: number;
  total: number;
  items: ExternalMcpItem[];
}

export interface ExternalMcpPreview {
  publisher: string;
  display_name?: string | null;
  summary?: string | null;
  license?: string | null;
  icon_key?: string | null;
  readme?: string;
  command?: string;
  args?: string[];
  env_keys?: string[];
  raw_source?: Record<string, unknown>;
}

/** 逐项同步/导入结果（§3.17：success/error/warning，部分失败不中断）。 */
export interface ExternalSyncResultItem {
  external_id: string;
  status: 'succeeded' | 'failed';
  /** 2026-12-04 D2：created/version_added/refreshed/unchanged（仅 succeeded 有意义）。 */
  result?: 'created' | 'version_added' | 'refreshed' | 'unchanged';
  capability_id?: string;
  version?: string;
  warning?: string;
  error_code?: string;
  error?: string;
}

export interface ExternalSyncResult {
  source: string;
  items: ExternalSyncResultItem[];
}

export function searchExternalSkills(
  source: ExternalSource,
  keyword: string,
  page = 1,
): Promise<ExternalSkillSearchResult> {
  const params = new URLSearchParams({source, keyword, page: String(page)});
  return request(`/api/v1/admin/capabilities/external/skills/search?${params}`);
}

export function previewExternalSkill(
  source: ExternalSource,
  externalId: string,
): Promise<ExternalSkillPreview> {
  const params = new URLSearchParams({source, external_id: externalId});
  return request(`/api/v1/admin/capabilities/external/skills/preview?${params}`);
}

/** 第三方技能同步：默认落草稿；categories 为批次单选分类（服务端整批先校验再对成功项落库）。 */
export function syncExternalSkills(
  source: ExternalSource,
  items: Array<{external_id: string; display_name?: string}>,
  idempotencyKey: string,
  categories?: string[],
): Promise<ExternalSyncResult> {
  return request('/api/v1/admin/capabilities/external/skills/sync', {
    method: 'POST',
    body: {source, items, categories: categories ?? []},
    headers: {'Idempotency-Key': idempotencyKey},
  });
}

export function searchExternalMcp(keyword: string, page = 1): Promise<ExternalMcpSearchResult> {
  const params = new URLSearchParams({keyword, page: String(page)});
  return request(`/api/v1/admin/capabilities/external/connectors/modelscope/search?${params}`);
}

export function previewExternalMcp(publisher: string): Promise<ExternalMcpPreview> {
  const params = new URLSearchParams({publisher});
  return request(`/api/v1/admin/capabilities/external/connectors/modelscope/preview?${params}`);
}

/** 魔搭 MCP 批量导入：items 只含 publisher/env_keys 等非敏感元数据；categories 批次单选分类。 */
export function importExternalMcp(
  items: Array<{publisher: string; display_name?: string; env_keys?: string[]}>,
  idempotencyKey: string,
  categories?: string[],
): Promise<ExternalSyncResult> {
  return request('/api/v1/admin/capabilities/external/connectors/modelscope/import', {
    method: 'POST',
    body: {items, categories: categories ?? []},
    headers: {'Idempotency-Key': idempotencyKey},
  });
}

/** 手动注册 MCP：只接收命令/URL/参数与环境变量键名，不接收凭证值；categories 批次单选分类。 */
export function importManualMcp(
  body: {
    transport: 'stdio' | 'http';
    display_name: string;
    command?: string;
    url?: string;
    args?: string[];
    env_keys?: string[];
    header_keys?: string[];
    permissions?: string[];
    categories?: string[];
    /** 2026-12-04 R4：图标随注册一次保存（须命中本地注册表；空/缺省＝无图标）。 */
    icon_key?: string | null;
    /** D9 认证声明（§3.17 import/manual-mcp；与内核 connector.json 同口径，零凭证值）。 */
    auth_type?: 'none' | 'bearer' | 'custom-header';
    credential_keys?: Array<{
      key: string;
      name: string;
      /** 值前缀（B2：http 声明可选；bearer 由服务端强制 "Bearer "）。 */
      prefix?: string;
      description: string;
      isRequired: boolean;
      isSecret: boolean;
    }>;
  },
  idempotencyKey: string,
): Promise<ExternalSyncResult> {
  return request('/api/v1/admin/capabilities/import/mcp', {
    method: 'POST',
    body,
    headers: {'Idempotency-Key': idempotencyKey},
  });
}

// ---- 技能草稿 API（§3.17 skills/draft、import-zip、draft/files…、draft/revert、draft/publish，2026-12-02） ----

/** 新建技能草稿响应（建能力＋草稿工作区，不建版本）。 */
export interface SkillDraftCreated {
  capability_id: string;
  kind: 'skill';
  publisher: string;
  display_name: string;
  summary?: string | null;
  status: CapabilityStatus;
  icon_key?: string | null;
  category_code?: string | null;
  has_draft: boolean;
}

/** 草稿文件树条目（path 为工作区相对路径）。 */
export interface SkillDraftFileEntry {
  path: string;
  size: number;
}

/** 编辑器首屏：能力投影＋草稿存在性＋文件树（published 无草稿时返回空树）。 */
export interface SkillDraftFiles {
  capability: {
    capability_id: string;
    kind: CapabilityKind;
    publisher: string;
    display_name: string;
    summary?: string | null;
    status: CapabilityStatus;
    category_code?: string | null;
    /** 能力级图标键（M10：编辑器投影携带，编辑信息保存不得清空）。 */
    icon_key?: string | null;
  };
  has_draft: boolean;
  base_version?: string | null;
  files: SkillDraftFileEntry[];
}

export interface SkillDraftPublishResult {
  capability_id: string;
  version: string;
  status: 'published';
  scan_verdict: string;
  archive_sha256: string;
}

/** 新建草稿：空白生成占位 frontmatter；skill_md_raw 用于单 SKILL.md 导入预填；
 * icon_key（2026-12-04 R4）随创建一次写入。 */
export function createSkillDraft(body: {
  skill_md_raw?: string;
  display_name?: string;
  category_code?: string | null;
  icon_key?: string | null;
}): Promise<SkillDraftCreated> {
  return request('/api/v1/admin/capabilities/skills/draft', {method: 'POST', body});
}

/** zip 导入：服务端解析建草稿工作区（不建版本）；批次补录分类；icon_key 随导入写入。 */
export function importSkillZip(
  file: Blob,
  filename: string,
  categoryCode?: string | null,
  iconKey?: string | null,
): Promise<SkillDraftCreated> {
  const form = new FormData();
  form.append('file', file, filename);
  if (categoryCode) form.append('category_code', categoryCode);
  if (iconKey) form.append('icon_key', iconKey);
  return request('/api/v1/admin/capabilities/skills/import-zip', {
    method: 'POST',
    rawBody: form,
  });
}

export function getSkillDraft(capabilityId: string): Promise<SkillDraftFiles> {
  return request(`/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files`);
}

export function readSkillDraftFile(
  capabilityId: string,
  path: string,
): Promise<{path: string; content: string}> {
  const params = new URLSearchParams({path});
  return request(
    `/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files/content?${params}`,
  );
}

/** 保存草稿文件；SKILL.md 保存时服务端按 frontmatter 同步能力级展示字段。 */
export function saveSkillDraftFile(
  capabilityId: string,
  path: string,
  content: string,
): Promise<{path: string; size: number}> {
  return request(`/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files/content`, {
    method: 'PUT',
    body: {path, content},
  });
}

/** 新建草稿文件（POST /draft/files；仅草稿态，路径越界与扩展名白名单服务端强制）。 */
export function createSkillDraftFile(
  capabilityId: string,
  path: string,
  content: string,
): Promise<{path: string; size: number}> {
  return request(`/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files`, {
    method: 'POST',
    body: {path, content},
  });
}

/** 删除草稿文件（SKILL.md 为入口文件不可删）。 */
export function deleteSkillDraftFile(
  capabilityId: string,
  path: string,
): Promise<{files: Array<{path: string; size: number}>}> {
  const params = new URLSearchParams({path});
  return request(
    `/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files/content?${params}`,
    {method: 'DELETE'},
  );
}

/** 二进制单文件上传（D7 multipart）：字节无损；文件夹上传由前端逐文件调用本端点。 */
export function uploadSkillDraftFile(
  capabilityId: string,
  path: string,
  file: File,
): Promise<{path: string; size: number; sha256: string}> {
  const form = new FormData();
  form.append('path', path);
  form.append('file', file, file.name);
  return request(
    `/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/files/upload`,
    {method: 'POST', rawBody: form},
  );
}

/** published→草稿基线（解最新 published 制品回工作区；重复调用幂等）。 */
export function revertSkillDraft(capabilityId: string): Promise<{
  capability_id: string;
  status: CapabilityStatus;
  base_version?: string | null;
  has_draft: boolean;
}> {
  return request(`/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/revert`, {
    method: 'POST',
  });
}

/** 发布草稿：组包→扫描→签名→draft 版本→发布→清草稿。 */
export function publishSkillDraft(
  capabilityId: string,
  version: string,
  changelog?: string,
): Promise<SkillDraftPublishResult> {
  return request(`/api/v1/admin/capabilities/${encodeURIComponent(capabilityId)}/draft/publish`, {
    method: 'POST',
    body: {version, changelog},
  });
}

// ---- 图标 API（§3.17 capability-icons；A-3/D4/D5，2026-12-02） ----

/** 图标上传（multipart image；png/jpg/svg＋服务端上限校验）→ icon_key。 */
export function uploadCapabilityIcon(file: File): Promise<{icon_key: string}> {
  const form = new FormData();
  form.append('file', file, file.name);
  return request('/api/v1/admin/capability-icons', {method: 'POST', rawBody: form});
}

/** 图标资产读取面路径（icon_key 只拼本地端点，禁远程 URL）。 */
export function capabilityIconAssetPath(iconKey: string): string {
  return `/api/v1/capability-icons/${encodeURIComponent(iconKey)}`;
}

/** 图标资产取回（登录态；返回 object URL 供 <img> 使用，失败抛 ApiRequestError）。 */
export async function fetchCapabilityIconObjectUrl(iconKey: string): Promise<string> {
  const token = accessToken();
  const headers: Record<string, string> = token ? {Authorization: `Bearer ${token}`} : {};
  const response = await fetch(capabilityIconAssetPath(iconKey), {headers});
  if (!response.ok) {
    throw new ApiRequestError({status: response.status});
  }
  return URL.createObjectURL(await response.blob());
}

/** 浏览图标代理路径（§3.17 2026-12-05 裁定；本地路径，禁远程 URL）。 */
export function externalIconProxyPath(source: string, externalId: string): string {
  return `/api/v1/admin/capabilities/external/icon?source=${encodeURIComponent(source)}`
    + `&external_id=${encodeURIComponent(externalId)}`;
}

/** 浏览图标代理取回（operator 登录态；缓存未命中 404 抛 ApiRequestError 由调用方回退）。 */
export async function fetchExternalIconObjectUrl(
  source: string,
  externalId: string,
): Promise<string> {
  const token = accessToken();
  const headers: Record<string, string> = token ? {Authorization: `Bearer ${token}`} : {};
  const response = await fetch(externalIconProxyPath(source, externalId), {headers});
  if (!response.ok) {
    throw new ApiRequestError({status: response.status});
  }
  return URL.createObjectURL(await response.blob());
}
