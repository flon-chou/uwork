/** window.uwork IPC 面类型与调用封装（消费方自持类型，ADR-022；渲染层零 electron 导入）。 */

export interface AuthConfig {
  version: number;
  login_methods: {
    email_password: boolean;
    phone_password: boolean;
    wechat: boolean;
  };
  registration: {
    email: boolean;
    open_registration: boolean;
    email_domain_allowlist: string[];
    human_verification: string;
  };
  login_page: {
    default_method: string;
    method_order: string[];
  };
}

export interface AuthCallResult {
  status: number;
  body: Record<string, unknown> & { detail?: string; code?: string };
}

interface UworkBridge {
  auth: {
    getAuthConfig: () => Promise<AuthCallResult>;
    requestCode: (email: string) => Promise<AuthCallResult>;
    register: (payload: { email: string; code: string; password: string }) => Promise<AuthCallResult>;
    login: (payload: { email: string; password: string }) => Promise<AuthCallResult>;
    // T03 命名操作：恢复/登出只返回账号展示信息与就绪/失败状态（§3.2 IPC 边界）
    restore: () => Promise<{ account: { account_id: string; email: string } | null }>;
    logout: () => Promise<{ logged_out: boolean; remote_confirmed: boolean }>;
    reset: (email: string) => Promise<AuthCallResult>;
    resetConfirm: (payload: { token: string; new_password: string }) => Promise<AuthCallResult>;
  };
  app: { dataRoot: () => Promise<string> };
  // 阶段 4 T13：邀请链与组织域（preload 白名单 IPC 类型；无凭据出入渲染层）
  invite: {
    registerInvited: (payload: { token: string; password: string }) => Promise<AuthCallResult>;
    accept: (token: string) => Promise<AuthCallResult>;
    onToken: (listener: (token: string) => void) => () => void;
  };
  org: {
    me: () => Promise<AuthCallResult>;
    detail: (orgId: string) => Promise<AuthCallResult>;
    spaces: (orgId: string, since?: string) => Promise<AuthCallResult>;
    createSpace: (orgId: string, name: string) => Promise<AuthCallResult>;
    leave: (orgId: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-c03：模型偏好域（内核 /v1/models 合并视图＋云端偏好读写；
  // 可选域——接线由统筹合并 preload 白名单通道后启用，页面测试以桩桥承载）
  settings?: {
    models: () => Promise<ModelsCatalogResult>;
    preferences: () => Promise<PreferencesResult>;
    savePreferences: (payload: {
      defaults: Record<string, unknown>;
      overrides: Record<string, unknown>;
    }) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-c07：本地知识库域（内核 /v1/kb 面，§8.13；可选域——接线同 settings）
  kb?: {
    list: () => Promise<KbListResult>;
    create: (payload: {name: string; embedding_model: string; dimensions: number}) => Promise<AuthCallResult>;
    docs: (kbId: string) => Promise<KbDocsResult>;
    disclosure: (kbId: string, files: {filename: string}[]) => Promise<KbDisclosure>;
    importDocs: (kbId: string, files: {filename: string; content: string}[], confirmed: boolean) => Promise<KbImportResult>;
    remove: (kbId: string, confirm: boolean) => Promise<AuthCallResult>;
    rebuild: (kbId: string, confirm: boolean) => Promise<KbImportResult>;
  };
}

/** 知识库卡片视图（内核 GET /v1/kb）。 */
export interface KbListResult {
  kbs: KbCard[];
}

export interface KbCard {
  kb_id: string;
  name: string;
  embedding_model: string;
  dimensions: number;
  collection: string;
  doc_count: number;
  index_status: "ready" | "indexing" | "error";
}

export interface KbDocsResult {
  docs: KbDocRun[];
}

export interface KbDocRun {
  doc_id: string;
  filename: string;
  status: "pending" | "parsing" | "chunking" | "indexing" | "ready" | "error";
  error: string | null;
  chunks: number;
}

/** 云嵌入告知（US-CLI-75：外发片段/目标服务/费用分别明示）。 */
export interface KbDisclosure {
  outbound: string;
  target_service: string;
  cost: string;
  file_count: number;
  requires_confirmation: boolean;
}

export interface KbImportResult {
  runs: KbDocRun[];
}

/** 内核能力注册表合并视图（GET /v1/models；§9.2 合并规则）。 */
export interface ModelsCatalogResult {
  overlay_available: boolean;
  models: ModelRow[];
}

export interface ModelRow {
  model_id: string;
  model_class: string;
  label: string;
  status: string;
  context_size: number | null;
  output_size: number | null;
  supports_thinking: boolean;
  thinking_forced: boolean;
  budget_only: boolean;
  is_available: boolean;
  unavailable_reason: string | null;
  display_group: string | null;
  sort_order: number;
  default_level: string;
  default_window_ratio: number;
  level_map: Record<string, unknown>;
  thinking_ineffective_risk: boolean;
  price: ModelPrice | null;
  slider_bounds: [number, number] | null;
  level_labels: Record<string, string>;
  has_official_card: boolean;
}

export interface ModelPrice {
  rate_version: number;
  input_credits_per_ktok?: string;
  output_credits_per_ktok?: string;
  [key: string]: unknown;
}

/** 偏好读写结果（云端 GET/PUT /v1/me/model-preferences；断网时回退本地缓存）。 */
export interface PreferencesResult {
  status: number;
  pref_version: number;
  defaults: Record<string, unknown>;
  overrides: Record<string, OverrideEntry>;
  /** 云端不可达时本地缓存的时间标注（§3.11.1「缓存于 <时间>」） */
  cached_at?: string;
}

export interface OverrideEntry {
  thinking?: boolean;
  level?: string;
  display?: boolean;
  window_tokens?: number;
}

declare global {
  interface Window {
    uwork: UworkBridge;
  }
}

export const authApi = (): UworkBridge["auth"] => window.uwork.auth;

export function detailOf(result: AuthCallResult): string {
  const detail = result.body.detail;
  return typeof detail === "string" && detail ? detail : "请求失败，请稍后重试";
}
