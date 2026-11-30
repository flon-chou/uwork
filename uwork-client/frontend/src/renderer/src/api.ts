/** window.uwork IPC 面类型与调用封装（消费方自持类型，ADR-022；渲染层零 electron 导入）。 */

import { errorMessage } from "./copy/errors";
import type { StreamEvent } from "../../shared/chat-events";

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

export type RestoreStatus = "restored" | "logged_out" | "unavailable";

export interface CreateOrderInput {
  plan_id: string;
  config_version: number;
}

export interface AuthCallResult {
  status: number;
  body: Record<string, unknown> & {
    detail?: string | { code?: string; message?: string };
    code?: string;
  };
}

export interface ChatSendResult {
  status: number;
  session_id?: string;
  agent_id?: string;
  bind_status?: number;
  code?: string;
  detail?: string;
  body: Record<string, unknown>;
}

export interface WorkspaceCreateOptions {
  icon?: string;
  color?: string;
  folder?: { real_path: string; confirmed: boolean };
}

export interface WorkspaceUpdatePatch {
  name?: string;
  icon?: string;
  color?: string;
}

export interface CustomModelRow {
  model_id: string;
  id: string;
  label: string;
  provider: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  enabled: boolean;
  credential_id: string;
  credential_type: string;
}

export interface ByokProvider {
  provider: string;
  label: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  key_url: string;
  icon_url: string | null;
}

export interface CustomModelCreateInput {
  label: string;
  provider: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
}

interface UworkBridge {
  auth: {
    getAuthConfig: () => Promise<AuthCallResult>;
    requestCode: (email: string) => Promise<AuthCallResult>;
    register: (payload: { email: string; code: string; password: string }) => Promise<AuthCallResult>;
    login: (payload: { email: string; password: string }) => Promise<AuthCallResult>;
    // T03 命名操作：恢复/登出只返回账号展示信息与就绪/失败状态（§3.2 IPC 边界）
    restore: () => Promise<{
      account: { account_id: string; email: string; display_name?: string } | null;
      restore_status: RestoreStatus;
      detail?: string;
      session_persistence?: "encrypted" | "memory_only";
    }>;
    getLastAccount: () => Promise<{ email: string | null }>;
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
  // T-b03 能力市场消费面（preload 白名单 IPC 类型）
  capabilities: {
    market: (kind: string) => Promise<AuthCallResult>;
    installed: () => Promise<AuthCallResult>;
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      Promise<AuthCallResult>;
    uninstall: (capabilityId: string) => Promise<AuthCallResult>;
    setEnabled: (capabilityId: string, enabled: boolean) => Promise<AuthCallResult>;
  };
  // T-b08 专家域（preload 白名单 IPC 类型）
  experts: {
    market: () => Promise<AuthCallResult>;
    installed: () => Promise<AuthCallResult>;
    install: (expertId: string) => Promise<AuthCallResult>;
    uninstall: (expertId: string, purge: boolean) => Promise<AuthCallResult>;
    versionCheck: (pairs: {expert_id: string; definition_version: number}[]) =>
      Promise<AuthCallResult>;
  };
  org: {
    me: () => Promise<AuthCallResult>;
    detail: (orgId: string) => Promise<AuthCallResult>;
    spaces: (orgId: string, since?: string) => Promise<AuthCallResult>;
    createSpace: (orgId: string, name: string) => Promise<AuthCallResult>;
    leave: (orgId: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-d03：个人计费面（GET /api/v1/me/balance 契约 §5.9；消费方自持类型，ADR-022）
  billing: {
    balance: () => Promise<AuthCallResult>;
    // T-d05：公开定价（GET /api/v1/pricing 免登录；含 upcoming 公告半边）
    pricing: () => Promise<AuthCallResult>;
    // T-d01：公开套餐（GET /api/v1/public/plans 免登录）＋下单/轮询（POST /api/v1/orders）
    plans: () => Promise<AuthCallResult>;
    createOrder: (body: CreateOrderInput) => Promise<AuthCallResult>;
    getOrder: (orderId: string) => Promise<AuthCallResult>;
    // T-d02：个人订阅（GET/PATCH/POST me/subscription；空态 404 透传）
    subscription: () => Promise<AuthCallResult>;
    setAutoRenew: (enabled: boolean) => Promise<AuthCallResult>;
    cancelSubscription: () => Promise<AuthCallResult>;
    // T-d04：消费明细（GET /api/v1/me/ledger 流水分页）
    ledger: (page?: number, size?: number) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-d07：设备级设置（settings.device.json；外观三选一＋皮肤）
  settings: {
    getAppearance: () => Promise<{ mode: "light" | "dark" | "system" }>;
    setAppearance: (mode: string) => Promise<{ mode: "light" | "dark" | "system" }>;
    // 阶段 5 T-c03＋M-4 收口：模型偏好域（内核 /v1/models 合并视图＋云端偏好读写）；
    // 成员保持可选形——消费方保留缺桥显式提示分支，页面测试以桩桥承载
    models?: () => Promise<ModelsCatalogResult>;
    getLastModel?: () => Promise<{ model_id: string | null }>;
    setLastModel?: (modelId: string) => Promise<{ ok: boolean }>;
    getSidebarCollapsed?: () => Promise<{ collapsed: boolean }>;
    setSidebarCollapsed?: (collapsed: boolean) => Promise<{ collapsed: boolean }>;
    preferences?: () => Promise<PreferencesResult>;
    savePreferences?: (payload: {
      defaults: Record<string, unknown>;
      overrides: Record<string, unknown>;
    }) => Promise<AuthCallResult>;
  };
  // 窗口态：全屏官方事件桥（切换钮锚点消费；成员可选形与 settings 同——旧桩桥免改）
  window?: {
    isFullScreen?: () => Promise<boolean>;
    onFullscreenChanged?: (listener: (fullscreen: boolean) => void) => () => void;
  };
  customModels: {
    list: () => Promise<{ status: number; body: { custom_models: CustomModelRow[] } }>;
    providers: () => Promise<{ status: number; body: { providers: ByokProvider[] } }>;
    probe: (input: { base_url: string; protocol: "openai" | "anthropic"; api_key: string }) => Promise<AuthCallResult & {
      body: AuthCallResult["body"] & { models?: { id: string }[] };
    }>;
    create: (input: CustomModelCreateInput) => Promise<AuthCallResult>;
    update: (input: { id: string; patch: Record<string, unknown> }) => Promise<AuthCallResult>;
    remove: (id: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-d08：应用内更新（手动下载/安装；stable 通道展示）
  updater: {
    status: () => Promise<{ version: string; channel: string }>;
    checkNow: () => Promise<Record<string, unknown>>;
    download: () => Promise<Record<string, unknown>>;
    installConfirmed: () => Promise<Record<string, unknown>>;
    onEvent: (
      listener: (event: { event: string; payload: Record<string, unknown> }) => void,
    ) => () => void;
  };
  // 阶段 5 T-d09/T-b09：迁移引导位（只读检测）＋导入向导（preload 白名单 IPC 类型）
  migration: {
    hint: () => Promise<{ legacy_detected: boolean; hint_dismissed?: boolean }>;
    dismissHint: () => Promise<{ dismissed: boolean }>;
    scan: () => Promise<AuthCallResult>;
    import: (ids: string[]) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-a02：工作空间域（preload 白名单 IPC 类型；§8.13 内核本地端点）
  workspace: {
    list: () => Promise<AuthCallResult>;
    pickFolder: () => Promise<{ canceled: boolean; path: string | null }>;
    create: (name: string, options?: WorkspaceCreateOptions) => Promise<AuthCallResult>;
    update: (spaceId: string, patch: WorkspaceUpdatePatch) => Promise<AuthCallResult>;
    convertDefault: (spaceId: string) => Promise<AuthCallResult>;
    archive: (spaceId: string) => Promise<AuthCallResult>;
    listArchived: () => Promise<AuthCallResult>;
    restore: (spaceId: string) => Promise<AuthCallResult>;
    listArchivedSessions: () => Promise<AuthCallResult>;
    archiveSession: (sessionId: string) => Promise<AuthCallResult>;
    restoreSession: (sessionId: string) => Promise<AuthCallResult>;
    // 阶段 5 T-a03：文件夹绑定域（追加段）
    folders: (spaceId: string) => Promise<AuthCallResult>;
    bindFolder: (spaceId: string, realPath: string, confirmed: boolean) => Promise<AuthCallResult>;
    setPrimary: (spaceId: string, folderId: string) => Promise<AuthCallResult>;
    unbind: (spaceId: string, folderId: string) => Promise<AuthCallResult>;
    // 阶段 5 T-a06：记忆页与 dream（追加段）
    memories: (spaceId: string) => Promise<AuthCallResult>;
    deleteMemory: (spaceId: string, memoryId: string) => Promise<AuthCallResult>;
    dream: (spaceId: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-a07＋H-4 生产接线：会话工作台（enter＝创建/复用会话；SSE 通道＋发送＋打断；§8.13）
  chat: {
    prepareDraft: (options?: { spaceId?: string; modelId?: string }) => Promise<{
      status: number; spaceId?: string; modelId?: string;
    }>;
    ensureSession: (input: { draftId: string; spaceId?: string; modelId: string }) => Promise<{
      status: number; session_id?: string; agent_id?: string; detail?: string;
    }>;
    open: (sessionId: string, agentId: string, after?: string | null) => Promise<{ ok: boolean }>;
    close: (sessionId: string) => Promise<{ ok: boolean }>;
    history: (input: { sessionId: string; agentId: string; before?: string }) => Promise<AuthCallResult>;
    setModel: (input: { sessionId: string; config: Record<string, unknown> }) => Promise<AuthCallResult>;
    modelConfig: (modelId: string) => Promise<AuthCallResult>;
    send: (input: {
      sessionId?: string; draftId?: string; text: string; spaceId?: string; modelId?: string;
    }) => Promise<ChatSendResult>;
    interrupt: (sessionId: string, agentId: string) => Promise<AuthCallResult>;
    onEvent: (
      listener: (sessionId: string, event: StreamEvent) => void,
    ) => () => void;
    // 侧栏两组列表数据（US-CLI-16；§8.6 界面分组）：主进程聚合官方会话×内核空间/绑定。
    // status≠200（未登录/内核不可达）时渲染层按「不可用」处理，不当作空列表。
    listSessions: () => Promise<{
      status: number;
      detail?: string;
      by_session: SidebarSessionView[];
      spaces: SidebarSpaceView[];
    }>;
  };

  // 阶段 5 T-c07＋M-4 收口：本地知识库域（内核 /v1/kb 面，§8.13；b64 载体过 IPC；
  // 成员保持可选形——消费方保留缺桥显式提示分支）
  kb?: {
    list: () => Promise<AuthCallResult>;
    create: (payload: {name: string; embedding_model: string; dimensions: number}) => Promise<AuthCallResult>;
    docs: (kbId: string) => Promise<AuthCallResult>;
    disclosure: (kbId: string, files: {filename: string}[]) => Promise<AuthCallResult>;
    importDocs: (kbId: string, files: {filename: string; content: string}[], confirmed: boolean) => Promise<AuthCallResult>;
    remove: (kbId: string, confirm: boolean) => Promise<AuthCallResult>;
    rebuild: (kbId: string, confirm: boolean) => Promise<AuthCallResult>;
  };
}

/** 知识库卡片视图（内核 GET /v1/kb）。 */
export interface KbListResult {
  kbs: KbCard[];
}

/** 侧栏会话行视图（主进程聚合官方会话记录）。 */
export interface SidebarSessionView {
  session_id: string;
  agent_id: string;
  name: string;
  updated_at: string;
  status: "idle" | "running" | "awaiting_confirmation";
  model: string;
}

/** 侧栏空间节点视图（含该空间会话；US-CLI-16 下组）。 */
export interface SidebarSpaceView {
  space_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  sessions: SidebarSessionView[];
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
  provider?: string | null;
  icon_url?: string | null;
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
  default_window_tokens: number | null;
  level_map: Record<string, unknown>;
  price: ModelPrice | null;
  slider_bounds: [number, number] | null;
  level_labels: Record<string, string>;
  has_official_card: boolean;
  source?: "platform" | "custom";
  credential_id?: string;
  credential_type?: string;
  upstream_model?: string;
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

/** 积分批次摘要行（有效批次；§5.5 lot 载体——来源/剩余/到期；字段对齐 MeBillingController。
 * remaining 实测为 BigDecimal 序列化的 JSON number，字符串仅为兼容口径）。 */
export interface CreditLotView {
  lot_id: string;
  source: string;
  remaining: string | number;
  expires_at: string | null;
  plan_snapshot_id?: string | null;
}

/** 余额卡数据源（US-CLI-43/44）：余额＋有效批次摘要只读（GET /api/v1/me/balance）。
 * balance 实测为 BigDecimal 序列化的 JSON number，字符串仅为兼容口径。 */
export interface BalanceView {
  account_id: string;
  balance: string | number;
  lots: CreditLotView[];
}

/** 账本流水分页（GET /api/v1/me/ledger；US-CLI-43⑨ 明细页数据源）。 */
export interface LedgerEntryView {
  occurred_at: string;
  type: "grant" | "consume" | "expire" | "adjust" | "platform_covered" | string;
  credits: string;
  lot_id: string | null;
  ref_type: string;
  ref_id: string;
  precision: "estimated" | "final" | string;
}

export interface LedgerView {
  page: number;
  size: number;
  total: number;
  items: LedgerEntryView[];
}

/** 展示层整数积分向上取整（§5.2.1：仅展示取整，不改账本精度）。 */
export function ceilCredits(value: string | number): number {
  return Math.ceil(Number(value));
}

/** 分时规则行（§5.4.2 时段匹配：multiplier 折扣或 absolute 自带四维价）。 */
export interface TimeBandView {
  id: string;
  band_start: string;
  band_end: string;
  weekdays: number[];
  pricing_mode: "multiplier" | "absolute";
  multiplier: number | null;
  input_credits_per_ktok: string | null;
  output_credits_per_ktok: string | null;
  cache_read_credits_per_ktok: string | null;
  cache_write_credits_per_ktok: string | null;
  rate_version: number;
  effective_from: string;
  effective_to: string | null;
}

/** 当前价目行（四维单价＋最低费＋参考结构单价＋分时规则）。 */
export interface ModelPriceView {
  model_id: string;
  provider: string;
  rate_version: number;
  effective_from: string;
  effective_to: string | null;
  input_credits_per_ktok: string;
  output_credits_per_ktok: string;
  cache_read_credits_per_ktok: string;
  cache_write_credits_per_ktok: string;
  min_charge_credits: string;
  cache_in_prompt_tokens: boolean;
  reference_price_credits_per_ktok: number | null;
  time_bands: TimeBandView[];
}

/** 公开定价视图（GET /api/v1/pricing；upcoming 无未来版本时字段缺省）。 */
export interface PricingView {
  rate_version: number;
  generated_at: string;
  models: ModelPriceView[];
  upcoming?: PricingUpcomingView[];
}

/** 未来生效版本（Q-8 公告数据半边：生效时间＋新旧四维价对照）。 */
export interface PricingUpcomingView {
  model_id: string;
  rate_version: number;
  effective_from: string;
  old_price: PricingSnapshotView;
  new_price: PricingSnapshotView;
}

export interface PricingSnapshotView {
  input_credits_per_ktok: string;
  output_credits_per_ktok: string;
  cache_read_credits_per_ktok: string;
  cache_write_credits_per_ktok: string;
  min_charge_credits: string;
}

/** 当前公开套餐（GET /api/v1/public/plans；下单锁定 plan_id 与 config_version）。 */
export interface PublicPlanView {
  plan_id: string;
  name: string;
  audience: "personal" | "organization" | "trial" | string;
  status: "active" | "disabled";
  price: number;
  currency: string;
  billing_cycle: "one_time" | "monthly" | "yearly" | string;
  credits_included: number;
  bonus_credits: number;
  validity_days: number | null;
  seat_count: number | null;
  config_version: number;
}

/** 订单视图（§5.12；个人面同机制）。 */
export interface OrderView {
  id: string;
  order_type: "first" | "renewal" | "upgrade" | string;
  status: "created" | "paid" | "closed" | "payment_conflict" | string;
  amount: string;
  out_trade_no: string;
  code_url?: string;
  conflict_reason?: string | null;
}

export const authApi = (): UworkBridge["auth"] => window.uwork.auth;

/** 工作空间行（内核 GET /v1/spaces 投影；kind 供左侧两组分组，§8.6）。 */
export interface SpaceRowView {
  id: string;
  name: string;
  kind: "normal" | "default";
  status: string;
  default_session_id: string | null;
  owner_type?: "account" | "organization";
  owner_id?: string;
  icon: string | null;
  color: string | null;
  updated_at: string;
}

/** 空间文件夹行（内核 GET /v1/spaces/{id}/folders 投影；available=换机探测派生位）。 */
export interface FolderRowView {
  id: string;
  real_path: string;
  alias: string | null;
  mode: string;
  is_primary: boolean;
  available: boolean;
}

/** 记忆条目投影（US-CLI-21：kind=digest/daily；不含记忆库物理路径）。 */
export interface MemoryEntryView {
  id: string;
  kind: "digest" | "daily";
  title: string;
  content: string;
  updated_at: string;
}

export function codeOf(result: AuthCallResult): string | undefined {
  const detail = result.body.detail;
  if (typeof detail === "object" && detail !== null && typeof detail.code === "string") {
    return detail.code;
  }
  return typeof result.body.code === "string" ? result.body.code : undefined;
}

export function detailOf(result: AuthCallResult): string {
  return errorMessage(result);
}
