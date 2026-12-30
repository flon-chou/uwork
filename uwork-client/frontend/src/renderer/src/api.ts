/** window.uwork IPC 面类型与调用封装（消费方自持类型，ADR-022；渲染层零 electron 导入）。 */

import { errorMessage } from "./copy/errors";
import type { StreamEnvelope, StreamEvent } from "../../shared/chat-events";
import type { CapabilityReference, ContentPart, SlashCommand } from "../../shared/chat-capabilities";
import type { AppearanceFontSize, AppearanceSelection } from "../../shared/appearance";
import type { RendererErrorReport } from "../../shared/renderer-error";
import type {
  SessionNotice,
  SessionStatusEvent,
  SessionStatusItem,
  SessionTerminalState,
} from "../../shared/session-status";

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

/** 开机启动实际状态（§11.18.1）：以操作系统读回状态为唯一依据。 */
export interface OpenAtLoginView {
  enabled: boolean;
  supported: boolean;
  requires_approval: boolean;
}

/** 通用设置视图（§11.18.2）。 */
export interface GeneralSettingsView {
  close_action: "background" | "quit";
  close_hint_seen: boolean;
  open_at_login: OpenAtLoginView;
  app_version: string;
}

/** 目录占用统计（§11.18.5）。 */
export interface DirectoryUsageView {
  path: string;
  bytes: number;
  files: number;
  directories: number;
  exists: boolean;
  error?: string;
}

/** 存储设置视图（§11.18.2/§11.18.5）。 */
export interface StorageSettingsView {
  default_base_path: string;
  is_default: boolean;
  application_data_path: string;
  data_root: string;
  /** 设备配置损坏：不静默回落默认；需在页面重新选择或恢复默认。 */
  config_corrupt?: boolean;
  recovered_storage_path?: string;
  usage: DirectoryUsageView;
  application_usage: DirectoryUsageView;
}

/** 快捷键命令视图（§11.18.3；与共享注册表同形）。 */
export interface ShortcutCommandView {
  id: string;
  label: string;
  scope: "global" | "editor";
  defaultKeys: string;
  keys: string | null;
  enabled: boolean;
  customized: boolean;
}

export interface ShortcutConflictView {
  keys: string;
  command_ids: string[];
}

export interface ShortcutsView {
  commands: ShortcutCommandView[];
  send_mode: "enter" | "modifier_enter";
  conflicts?: ShortcutConflictView[];
}

/** 通知设置视图（§11.18.4）。 */
export interface NotificationsView {
  enabled: boolean;
  enabled_types: string[];
  dnd_window: { start: string; end: string } | null;
  supported: boolean;
}

export interface ExitCheckRequest {
  request_id: string;
  window_id: number;
  account_id: string | null;
}

/** 本地数据分类视图（§11.18.6）。 */
export interface LocalDataCategoryView {
  kind: "cache" | "temporary" | "history_logs" | "account";
  label: string;
  bytes: number;
  files: number;
  directories: number;
  clearable: boolean;
  skipped: number;
  reason?: string;
}

export interface LocalDataView {
  categories: LocalDataCategoryView[];
  account: { account_id: string | null; active: boolean };
}

/** 个人偏好视图（内核 GET/PUT /v1/personal-preference；账号级本机）。 */
export interface PersonalPreferenceView {
  enabled: boolean;
  content: string;
  max_chars: number;
  updated_at: string | null;
}

export interface PersonalPreferenceSavePayload {
  enabled: boolean;
  content: string;
}

export interface LocalDataClearResult {
  kind: string;
  cleared_bytes: number;
  cleared_files: number;
  skipped: number;
  failed: number;
  message?: string;
  logged_out?: boolean;
  requires_recovery?: boolean;
}

export interface LocalDataClearOperation {
  operation_id: string;
  account_id: string;
  categories: string[];
  phase: string;
  status: "running" | "stopped" | "done";
  updated_at: string;
}

/** 退出检查摘要：只含未保存文件的名称与路径，不含正文。 */
export interface ExitCheckSummary {
  request_id: string;
  window_id: number;
  account_id: string | null;
  unsaved_files: { name: string; path: string }[];
  unsaved_unknown: boolean;
  task_state: string;
  blockers: string[];
}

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

/** 编辑截断重发命令（Task 15 端点载荷；client_message_id 由 renderer 确认时新生成，
 * 不扩展 SendCommand、不把 target 塞进普通 send，§9.1）。 */
export interface EditResendCommand {
  client_message_id: string;
  session_id: string;
  target_message_id: string;
  payload: { text: string; content_parts?: ContentPart[]; model_id: string; attachment_ids?: string[] };
}

/** 编辑重发受理结果（DispatchRecord 投影；status∈prepared|dispatching|accepted|unknown，
 * 409 CHAT_EDIT_CONFLICT/CHAT_DISPATCH_CONFLICT 与 422/502 原样透传）。 */
export interface EditResendResult {
  status: number;
  body: {
    status?: string;
    client_message_id?: string;
    queue_item_id?: string | null;
    error_code?: string | null;
    [key: string]: unknown;
  };
  code?: string;
  detail?: string;
}

/** 发送/编辑 dispatch 行投影（内核 DispatchRecord；GET pending 的 body.dispatches 元素，
 * 新建/放弃草稿的 pending 守卫按 status∈{dispatching,accepted,unknown} 拦截清理，§7.1）。 */
export interface PendingDispatchView {
  client_message_id: string;
  owner_type: "draft" | "session" | string;
  owner_id: string;
  operation: "send" | "edit_resend" | string;
  status: "prepared" | "dispatching" | "accepted" | "unknown" | "failed" | string;
  session_id?: string | null;
  agent_id?: string | null;
  queue_item_id?: string | null;
  error_code?: string | null;
  [key: string]: unknown;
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
  protocol: "openai" | "anthropic" | "systemone";
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  purpose: "chat" | "embedding" | "decision";
  dimensions: number | null;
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
  protocol: "openai" | "anthropic" | "systemone";
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
  purpose: "chat" | "embedding" | "decision";
  dimensions: number | null;
}

// —— 附件域（聊天窗口重设计 Task 9；§13/§4：消费方自持类型，ADR-022）——

/** 附件 owner（draft/session 二选一；同一时刻只属于一个 owner）。 */
export interface AttachmentOwnerRef {
  owner_type: "draft" | "session";
  owner_id: string;
}

/** 附件安全元数据（renderer 唯一可见形态；路径/nonce/file_identity 不出 main，§13.1）。 */
export interface AttachmentView {
  attachment_id: string;
  name: string;
  size: number;
  mime: string;
  status: "selected" | "validating" | "ask_required" | "ready" | "attached" | "checking" |
  "stale" | "denied" | "removed" | string;
  owner?: AttachmentOwnerRef;
}

/** 附件选择/投喂结果（directories 为目录名列表：directory_detected 引导绑定空间，US-CLI-12）。 */
export interface AttachmentPickResult {
  status: number;
  canceled: boolean;
  attachments: AttachmentView[];
  directories: string[];
  detail?: string;
}

/** 统一预览开启结果（main IPC 返回 {status,body}；上传即同意，直接签发受限预览会话）。 */
export interface AttachmentPreviewResult {
  status: number;
  body?: {
    ok?: boolean;
    preview_kind?: "image" | "text" | "markdown" | "pdf" | "html" | "other";
    preview_url?: string;
    preview_session_id?: string;
    code?: string;
    detail?: unknown;
  };
  requires_confirm?: boolean;
  attachment?: AttachmentView;
}

/** 系统打开结果（exact path 不出 main）。 */
export interface AttachmentSystemOpenResult {
  status: number;
  body?: { ok?: boolean; code?: string; detail?: unknown };
  requires_confirm?: boolean;
  attachment?: AttachmentView;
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
      code?: string;
      session_persistence?: "encrypted" | "memory_only";
    }>;
    getLastAccount: () => Promise<{ email: string | null }>;
    logout: () => Promise<{ logged_out: boolean; remote_confirmed: boolean }>;
    reset: (email: string) => Promise<AuthCallResult>;
    resetConfirm: (payload: { token: string; new_password: string }) => Promise<AuthCallResult>;
  };
  app: { dataRoot: () => Promise<string> };
  // 渲染层错误摘要单方法上报；可选声明避免既有测试桩桥类型断裂
  diagnostics?: {
    reportRendererError: (report: RendererErrorReport) => Promise<unknown>;
  };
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
    /** hooks 统一清单（§3.20.8：用户级＋插件双源，来源标注＋事件→handler 明细＋skipped）。 */
    hooks: () => Promise<AuthCallResult>;
    /** 用户级 hooks 读面（§3.18 GET /v1/capabilities/hooks/user）：配置＋state，缺失＝空态。 */
    hooksUser: () => Promise<AuthCallResult>;
    /** 用户级整份保存（§3.18 PUT /v1/capabilities/hooks/user）：内核校验＋原子写。 */
    hooksUserSave: (payload: { hooks: Record<string, unknown>; state: Record<string, boolean> }) =>
      Promise<AuthCallResult>;
    /** 插件 hooks 正文只读预览（§3.18 GET /v1/capabilities/{plugin_id}/hooks）。 */
    hooksPluginBody: (pluginId: string) => Promise<AuthCallResult>;
    /** 消费面分类字典（§3.17；仅 published 分类，code/label/sort_order，无管理面字段）。 */
    marketCategories: (kind: string) => Promise<AuthCallResult>;
    /** 本机能力引用目录（设备＋账号安装、启用/策略/凭证可用性；只读，不触发启停）。 */
    references: (input: { owner_type: "draft" | "session"; owner_id: string; space_id?: string }) =>
      Promise<{ status: number; body: { capabilities?: CapabilityReference[]; commands?: SlashCommand[]; detail?: unknown } }>;
    /** C7：已安装详情（事实＋入口内容＋凭证键态＋组件；内容读本地安装目录，零凭证值）。 */
    detail: (capabilityId: string) => Promise<AuthCallResult>;
    /** T1-6：市场版本入口内容（代理云端 C2 公开端点；内容为制品公开材料，零凭证值）。 */
    versionContent: (capabilityId: string, version: string) => Promise<AuthCallResult>;
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      Promise<AuthCallResult>;
    /** F：导入预览（主进程弹选择框＋传输暂存→内核解析单源；取消时 body.canceled=true）。 */
    importPreview: (mode: "zip" | "directory") => Promise<AuthCallResult>;
    /** F：导入落盘（origin=custom、confirmed=true、method=import；installed 不自动启用）。 */
    import: (input: {archive_path: string; kind: string; display_name?: string}) =>
      Promise<AuthCallResult>;
    /** 连接器手动注册（§3.12.1 custom form；只传凭证键名，值走钥匙串）；主进程生成短 ID 与 key_ref。 */
    custom: (input: {
      kind: "connector";
      display_name: string;
      mcp_type: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      env_keys?: string[];
    }) => Promise<AuthCallResult>;
    uninstall: (capabilityId: string) => Promise<AuthCallResult>;
    orphans: () => Promise<AuthCallResult>;
    cleanupOrphans: (input: {
      capability_ids: string[];
      confirmed: boolean;
      scope?: "device" | "account";
    }) => Promise<AuthCallResult>;
    rollback: (capabilityId: string, version: string) => Promise<AuthCallResult>;
    setEnabled: (capabilityId: string, enabled: boolean, spaceId?: string | null) => Promise<AuthCallResult>;
    // D10a：能力资产图标数据 URL（主进程持登录态取资产；失败回退 null → 类型默认图标）
    iconDataUrl: (iconKey: string) => Promise<string | null>;
    // C2：连接器凭证授权（只回键名/状态/更新时间；值经安全存储，永不回显）
    secrets: {
      list: (capabilityId?: string | null) => Promise<AuthCallResult>;
      set: (input: { capability_id: string; key_ref: string; value: string }) =>
        Promise<AuthCallResult>;
      revoke: (input: { capability_id: string; key_ref: string }) => Promise<AuthCallResult>;
    };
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
    // 消费明细分页（from/to/type 过滤）、结算轮分页、个人订单分页与原订单续付（§5.14）
    ledger: (params?: { page?: number; size?: number; from?: string; to?: string; type?: string }) => Promise<AuthCallResult>;
    rounds?: (params?: {
      page?: number; size?: number; from?: string; to?: string; model_id?: string; kind?: string;
    }) => Promise<AuthCallResult>;
    orders?: (params?: { page?: number; size?: number; status?: string }) => Promise<AuthCallResult>;
    recreatePayment?: (orderId: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-d07：设备级设置（settings.device.json；外观 selection 值域，schema v2 主题库）
  settings: {
    getAppearance: () => Promise<{ selection: AppearanceSelection; font_size?: AppearanceFontSize }>;
    setAppearance: (selection: string) => Promise<{ selection: AppearanceSelection; recovered: boolean }>;
    // 字体大小（六轮反馈）：可选形沿模型偏好域口径，缺桥时画廊只即时生效不持久化
    getFontSize?: () => Promise<{ font_size: AppearanceFontSize }>;
    setFontSize?: (size: string) => Promise<{ font_size: AppearanceFontSize }>;
    // 对话展示偏好（设备级）：执行时是否自动展开当前步骤详情，默认关闭
    getChatDisplay?: () => Promise<{ expand_running_detail: boolean }>;
    setChatDisplay?: (payload: { expand_running_detail: boolean }) =>
      Promise<{ expand_running_detail: boolean }>;
    // 阶段 5 T-c03＋M-4 收口：模型偏好域（内核 /v1/models 合并视图＋云端偏好读写）；
    // 成员保持可选形——消费方保留缺桥显式提示分支，页面测试以桩桥承载
    models?: () => Promise<ModelsCatalogResult>;
    getLastModel?: () => Promise<{ model_id: string | null }>;
    setLastModel?: (modelId: string) => Promise<{ ok: boolean }>;
    getLastPermissionMode?: () => Promise<{ permission_mode: string | null }>;
    setLastPermissionMode?: (mode: string) => Promise<{ ok: boolean }>;
    getSidebarCollapsed?: () => Promise<{ collapsed: boolean }>;
    setSidebarCollapsed?: (collapsed: boolean) => Promise<{ collapsed: boolean }>;
    preferences?: () => Promise<PreferencesResult>;
    savePreferences?: (payload: {
      defaults: Record<string, unknown>;
      overrides: Record<string, unknown>;
    }) => Promise<AuthCallResult>;
  };
  // 基础设置域（§11.18.2）：通用/存储/快捷键/通知
  // 缺桥形：旧桩桥与预览夹具不强制补全；消费方保留缺桥显式提示分支
  basic?: {
    getGeneral: () => Promise<GeneralSettingsView>;
    setCloseAction: (action: string) => Promise<{ close_action: string }>;
    setOpenAtLogin: (enabled: boolean) => Promise<{ open_at_login: OpenAtLoginView }>;
    dismissCloseHint: () => Promise<{ close_hint_seen: boolean }>;
    getStorage: () => Promise<StorageSettingsView>;
    chooseDefaultDirectory: () => Promise<{ path: string | null; canceled: boolean; error?: string }>;
    resetDefaultDirectory: () => Promise<{ default_base_path: string; is_default: boolean }>;
    openDirectory: (kind: string) => Promise<{ opened: boolean; path: string }>;
    getShortcuts: () => Promise<ShortcutsView>;
    setShortcuts: (payload: { overrides: Record<string, string | null>; send_mode: string }) => Promise<ShortcutsView>;
    resetShortcuts: () => Promise<ShortcutsView>;
    resetShortcut: (commandId: string) => Promise<ShortcutsView>;
    getNotifications: () => Promise<NotificationsView>;
    setNotifications: (payload: {
      enabled?: boolean;
      enabled_types?: string[];
      dnd_window?: { start: string; end: string } | null;
    }) => Promise<NotificationsView>;
    testNotification: () => Promise<{ delivered: boolean; reason?: string }>;
  };
  exitCheck?: {
    onRequest: (listener: (request: ExitCheckRequest) => void) => () => void;
    respond: (summary: ExitCheckSummary) => Promise<{ ok: boolean }>;
  };
  // 外壳动作（US-CLI-55；§11.2）：托盘菜单动作与后台关闭提示
  shell?: {
    onNewTask: (listener: () => void) => () => void;
    onOpenSettings: (listener: () => void) => () => void;
    onCloseHint: (listener: (payload: { message: string }) => void) => () => void;
  };
  // 个人偏好域（账号级本机，仅当前账号；内核 /v1/personal-preference 票据通道）
  personalPreference: {
    get: () => Promise<AuthCallResult>;
    save: (payload: PersonalPreferenceSavePayload) => Promise<AuthCallResult>;
  };
  // 本地数据域（US-CLI-52；§11.18.6）
  localData?: {
    get: () => Promise<LocalDataView>;
    clear: (payload: { kind: string; confirmed: boolean }) => Promise<LocalDataClearResult>;
    getClear: () => Promise<LocalDataClearOperation | null>;
    continueClear: (operationId: string) => Promise<LocalDataClearResult>;
    stopClear: (operationId: string) => Promise<{ status: string; remaining: string[] }>;
  };
  // 窗口态：全屏官方事件桥（切换钮锚点消费；成员可选形与 settings 同——旧桩桥免改）
  window?: {
    isFullScreen?: () => Promise<boolean>;
    onFullscreenChanged?: (listener: (fullscreen: boolean) => void) => () => void;
  };
  customModels: {
    list: () => Promise<{ status: number; body: { custom_models: CustomModelRow[] } }>;
    providers: () => Promise<{ status: number; body: { providers: ByokProvider[] } }>;
    probe: (input: { base_url: string; protocol: "openai" | "anthropic" | "systemone"; api_key: string }) => Promise<AuthCallResult & {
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
    // Task 18：永久删除（内核 DELETE /v1/sessions|/v1/spaces 代理；204 即成功，
    // 无 DeleteResult；blocked→409 带 extra.reason，可重试失败→503）
    deleteSession: (sessionId: string) => Promise<AuthCallResult>;
    deleteSpace: (spaceId: string) => Promise<AuthCallResult>;
    // 阶段 5 T-a03：文件夹绑定域（追加段）
    folders: (spaceId: string) => Promise<AuthCallResult>;
    bindFolder: (spaceId: string, realPath: string, confirmed: boolean) => Promise<AuthCallResult>;
    setPrimary: (spaceId: string, folderId: string) => Promise<AuthCallResult>;
    unbind: (spaceId: string, folderId: string) => Promise<AuthCallResult>;
    // 知识库绑定（US-CLI-206；§8.13；2026-12-25）
    listKbs: (spaceId: string) => Promise<AuthCallResult>;
    bindKb: (spaceId: string, kbId: string) => Promise<AuthCallResult>;
    unbindKb: (spaceId: string, kbId: string) => Promise<AuthCallResult>;
    // 记忆页与手动 dream 整理（US-CLI-21；§8.7/§8.13）：scope 为记忆作用域 default 或空间 id
    memories: (scope: string) => Promise<AuthCallResult>;
    memoryEntry: (scope: string, entryId: string) => Promise<AuthCallResult>;
    createMemory: (scope: string, payload: MemoryCreatePayload) => Promise<AuthCallResult>;
    saveMemory: (scope: string, payload: MemorySavePayload) => Promise<AuthCallResult>;
    deleteMemory: (scope: string, entryId: string) => Promise<AuthCallResult>;
    clearMemories: (scope: string) => Promise<AuthCallResult>;
    dream: (scope: string) => Promise<AuthCallResult>;
  };
  // 阶段 5 T-a07 → 聊天窗口重设计 Task 10/12：chat 域＝内核产品代理＋官方 SSE 代际 relay。
  // T12 已收敛：prepareDraft/ensureSession/modelConfig 与旧 (sessionId,event) onEvent 删除；
  // open/close/history/send/setModel 只留新形状；Task 10 新面收敛为必选（ADR-022 消费方自持）。
  chat: {
    /** 后台官方 SSE：登记代际后立即返回 {ok, stream_id, generation}，上游后台建立。 */
    open: (input: {
      session_id: string; agent_id: string; after?: string | null;
    }) => Promise<{ ok: boolean; stream_id?: string; generation?: number }>;
    /** 显式取消：会话 ID＋代际双匹配；返回 not_loaded/not_subscribed/cancelled。 */
    close: (input: {
      session_id: string; stream_id: string;
    }) => Promise<{ ok: boolean; result?: "not_loaded" | "not_subscribed" | "cancelled" }>;
    history: (input: {
      sessionId: string; before?: string; limit?: number;
    }) => Promise<AuthCallResult>;
    /** 模型切换：只传 {model_id}，凭据配置不出 main（五态 200/409/422/404/502）。 */
    setModel: (input: { sessionId: string; model_id: string }) => Promise<AuthCallResult>;
    /** 手动改名（内核 PATCH /v1/sessions/{id}/title；422 CHAT_SESSION_TITLE_INVALID）。 */
    renameSession: (input: { sessionId: string; name: string }) => Promise<AuthCallResult>;
    /** 权限档切换（2026-12-01 整改轮）：409＝轮次运行中，detail={code,message} 结构化。 */
    setPermissionMode: (input: {
      sessionId: string; permission_mode: "default" | "accept_edits" | "bypass";
    }) => Promise<AuthCallResult>;
    /** 单次幂等发送（内核 POST /v1/chat/send；unknown 由 renderer 显式 reconcile）。 */
    send: (input: {
      client_message_id: string;
      owner_type: "draft" | "session";
      owner_id: string;
      payload: {
        text: string; content_parts?: ContentPart[]; model_id: string; space_id?: string; attachment_ids?: string[];
        permission_mode?: "default" | "accept_edits" | "bypass";
      };
    }) => Promise<ChatSendResult>;
    interrupt: (sessionId: string, agentId: string) => Promise<AuthCallResult>;
    // 外链白名单（Task 9；显式点击统一入口，仅 http/https/mailto）
    openExternal?: (url: string) => Promise<{ status: number; body: { ok: boolean; detail?: string } }>;
    // 侧栏两组列表数据（US-CLI-16；§8.6 界面分组）：内核 /v1/chat/sessions 聚合＋composeSidebar。
    // status≠200（未登录/内核不可达）时渲染层按「不可用」处理，不当作空列表。
    listSessions: () => Promise<{
      status: number;
      detail?: string;
      by_session: SidebarSessionView[];
      spaces: SidebarSpaceView[];
    }>;
    // —— Task 10 安全投影面（必选形）——
    /** 内核快照＋安全投影（工具正文/路径已剥离；SafeSnapshot 形由 pages/chat 自持，ADR-022）。 */
    snapshot: (sessionId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
    /** 轮读聚合（GET /v1/chat/{id}/rounds/{reply_id} 纯代理）。 */
    getRound: (sessionId: string, replyId: string) => Promise<AuthCallResult>;
    lookupSessions?: (sessionIds: string[]) => Promise<{
      status: number;
      body: { sessions?: SessionLookupItemView[]; detail?: unknown };
    }>;
    /** HITL 原子 resume（decisions 只含 tool_call_id/request_digest/confirmed）。 */
    resume: (input: {
      session_id: string; agent_id: string; reply_id: string;
      decisions: Array<{ tool_call_id: string; request_digest: string; confirmed: boolean }>;
    }) => Promise<AuthCallResult>;
    /** AskUser 问答原子回投（五轮反馈 §10.6；体态六态同 resume）。 */
    answer: (input: {
      session_id: string; agent_id: string; reply_id: string;
      results: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other?: string | null }>;
  }>;
    }) => Promise<AuthCallResult>;
    /** 发送 unknown 显式对账（POST /v1/chat/dispatches/{id}/reconcile）。 */
    reconcile: (clientMessageId: string) => Promise<AuthCallResult>;
    /** 编辑截断重发（Task 15 端点；请求期间不乐观截断，unknown 由 renderer 周期重读 snapshot 收口）。 */
    editAndResend: (input: EditResendCommand) => Promise<EditResendResult>;
    /** 消息级分支任务（US-CLI-215；成功返回 {session_id, agent_id, title}）。 */
    branch: (input: {
      sessionId: string; messageId: string; branchRequestId: string;
    }) => Promise<AuthCallResult>;
    /** 重启后未完成发送/编辑核对（body.dispatches 为 DispatchRecord 行投影，PendingDispatchView）。 */
    pendingDispatches: (
      ownerType: "draft" | "session",
      ownerId: string,
    ) => Promise<AuthCallResult>;
    /** 单派发读取（内核按 §8.17.7 判定孤儿并落 failed）。 */
    getDispatch: (clientMessageId: string) => Promise<AuthCallResult>;
    /** attach 登记：冲刷该代际在 open 与 attachReady 之间的缓冲事件。 */
    attachReady: (streamId: string) => Promise<{ ok: boolean; count?: number; result?: string }>;
    /** 安全事件订阅：投影后的 StreamEnvelope（stream_id/seq/event_id，§6.3）。 */
    onStream: (listener: (envelope: StreamEnvelope) => void) => () => void;
    /** 当前会话官方团队详情（无团队为 team:null；成员状态取官方读面）。 */
    team: (sessionId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
    /** 会话挂接知识库清单/整体设置（US-CLI-206；§8.13）。 */
    listKbs: (sessionId: string) => Promise<AuthCallResult>;
    setKbs: (sessionId: string, kbIds: string[]) => Promise<AuthCallResult>;
    /** 附属订阅事件（成员历史种子与实时安全事件，§11.17.12）。 */
    onSubagentEvent: (listener: (payload: {
      leader_session_id: string; session_id: string; event: StreamEvent;
    }) => void) => () => void;
    /** 会话状态通道（§11.17.9）：主进程唯一订阅，renderer 只收投影事件；起停携带账号作用域。 */
    startSessionStatus: (accountId: string) => Promise<{ ok: boolean }>;
    stopSessionStatus: (accountId: string) => Promise<{ ok: boolean }>;
    /** 会话已读位置（§8.17.4/§11.17.9）：读取当前账号作用域的已读位置（旧作用域返回 ok:false 空表）。 */
    getSessionRead: (
      accountId: string,
    ) => Promise<{ ok: boolean; read_positions: Record<string, string> }>;
    /** 标记某会话已读至指定终态轮 reply_id；ok 仅在主进程写入确认后为 true。 */
    markSessionRead: (
      accountId: string,
      sessionId: string,
      replyId: string,
    ) => Promise<{ ok: boolean }>;
    onSessionStatus: (listener: (event: SessionStatusEvent) => void) => () => void;
    onSessionNotice: (listener: (notice: SessionNotice) => void) => () => void;
    onSessionOpen: (
      listener: (target: { session_id: string; agent_id: string }) => void,
    ) => () => void;
  };

  // 聊天窗口重设计 Task 9：附件域（白名单 IPC；主进程持有路径与 grant，renderer 只见安全元数据；
  // 可选形——消费方保留缺桥显式提示分支，与 settings/kb 追加段同制）
  attachments?: {
    setOwner: (owner: AttachmentOwnerRef) => Promise<{ status: number; body: { ok: boolean } }>;
    clearOwner: () => Promise<{ status: number; body: { ok: boolean } }>;
    pick: () => Promise<AttachmentPickResult>;
    list: () => Promise<{ status: number; body: { attachments: AttachmentView[] }; detail?: string }>;
    validate: (attachmentId: string) =>
      Promise<{ status: number; body: { attachment?: AttachmentView }; detail?: string }>;
    remove: (attachmentId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
    cleanupOwner: () => Promise<{ status: number; body: Record<string, unknown> }>;
    preview: (attachmentId: string) => Promise<AttachmentPreviewResult>;
    /** 内置预览关闭通道（main 删预览会话表项即撤销授权面；幂等）。 */
    closePreview: (previewSessionId: string) => Promise<{ status: number; body: { ok: boolean } }>;
    openSystem: (attachmentId: string) => Promise<AttachmentSystemOpenResult>;
    download: (attachmentId: string) => Promise<KbDownloadResult>;
    showInFolder: (attachmentId: string) => Promise<{ status: number; body: { ok?: boolean; code?: string; detail?: unknown } }>;
    copyPath?: (attachmentId: string) => Promise<{ status: number; body: { ok?: boolean; code?: string; detail?: unknown } }>;
    openInTerminal?: (attachmentId: string) => Promise<{ status: number; body: { ok?: boolean; code?: string; detail?: unknown } }>;
    editContent: (attachmentId: string) => Promise<{
      status: number;
      body?: { content?: string; file_identity?: string; detail?: unknown; code?: string };
    }>;
    saveContent: (attachmentId: string, content: string, baseIdentity: string) => Promise<{
      status: number;
      body?: { ok?: boolean; size?: number; file_identity?: string; code?: string; detail?: unknown };
    }>;
    /** 预览联网单次授权（仅 http/https；main 校验 DNS/私网并受限抓取，正文经 uwork-preview 通道返回）。 */
    grantPreviewNetwork: (previewSessionId: string, url: string) => Promise<{
      status: number;
      body: { ok?: boolean; proxy_url?: string; code?: string; detail?: unknown };
      code?: string;
    }>;
    /** 附件清单变更广播（登记/移除/确认添加/清理后触发；attachments＝本次新登记的安全元数据）。 */
    onChanged: (listener: (payload: { attachments?: AttachmentView[] }) => void) => () => void;
  };

  // 阶段 5 T-c07＋M-4 收口：本地知识库域（内核 /v1/kb 面，§8.13；b64 载体过 IPC；
  // 成员保持可选形——消费方保留缺桥显式提示分支）
  kb?: {
    list: () => Promise<AuthCallResult>;
    create: (payload: {name: string}) => Promise<AuthCallResult>;
    createReadiness: () => Promise<{ ready: boolean }>;
    update: (payload: KbUpdateInput) => Promise<AuthCallResult>;
    docs: (kbId: string) => Promise<AuthCallResult>;
    importDocs: (kbId: string, files: {filename: string; content: string}[]) => Promise<AuthCallResult>;
    remove: (kbId: string, confirm: boolean) => Promise<AuthCallResult>;
    removeDoc: (payload: KbDocRef) => Promise<AuthCallResult>;
    docText: (payload: KbDocRef) => Promise<AuthCallResult>;
    retryDoc: (payload: KbDocRef) => Promise<AuthCallResult>;
    supportedTypes: () => Promise<AuthCallResult>;
    download: (payload: KbDocRef) => Promise<KbDownloadResult>;
    previewDoc: (payload: KbDocRef) => Promise<KbPreviewDocResult>;
    openDocExternally: (payload: KbDocRef) => Promise<AuthCallResult>;
    listSpaces: (kbId: string) => Promise<AuthCallResult>;
  };
  // 定时任务域（内核 /v1/automation 面；§10.10 端点契约）
  automation: {
    list: (includeDeleted?: boolean) => Promise<AuthCallResult>;
    create: (payload: AutomationCreateInput) => Promise<AuthCallResult>;
    update: (payload: AutomationUpdateInput) => Promise<AuthCallResult>;
    remove: (taskId: string) => Promise<AuthCallResult>;
    occurrences: (payload: { limit?: number; before?: string; task_id?: string; status?: string }) => Promise<AuthCallResult>;
    rerun: (payload: { task_id: string; occurrence_id: string; idempotency_id: string }) => Promise<AuthCallResult>;
    templates: () => Promise<AuthCallResult>;
    getKeepAwake: () => Promise<AuthCallResult>;
    setKeepAwake: (enabled: boolean) => Promise<AuthCallResult>;
  };
}

/** 知识库卡片视图（内核 GET /v1/kb）。 */
export interface KbListResult {
  kbs: KbCard[];
}

/** 自动任务计划三型（§10.2；界面只显示 schedule_text，不显示本结构）。 */
export type AutomationSchedule =
  | { type: "once"; at: string }
  | { type: "interval"; every_seconds: number }
  | { type: "calendar"; cron: string; timezone?: string };

export type AutomationOutputMode = "new_session" | "merged";

/** 任务定义视图（§10.10；已删除任务同形，由墓碑分区只读展示）。 */
export interface AutomationTaskView {
  id: string;
  name: string;
  prompt: string;
  schedule: AutomationSchedule | null;
  schedule_text: string;
  space_id: string;
  enabled: boolean;
  revision: number;
  next_due_at: string | null;
  model_id: string | null;
  expires_at: string | null;
  output_mode: AutomationOutputMode;
  unattended: boolean;
  created_at: string;
  updated_at: string;
}

export interface AutomationCreateInput {
  name: string;
  prompt: string;
  schedule: AutomationSchedule;
  space_id: string;
  enabled?: boolean;
  source?: "blank" | "template" | "conversation";
  model_id?: string | null;
  expires_at?: string | null;
  output_mode?: AutomationOutputMode;
  unattended?: boolean;
}

export interface AutomationUpdateInput {
  task_id: string;
  name?: string;
  prompt?: string;
  schedule?: AutomationSchedule;
  space_id?: string;
  enabled?: boolean;
  model_id?: string | null;
  expires_at?: string | null;
  output_mode?: AutomationOutputMode;
  unattended?: boolean;
}

export type AutomationOccurrenceStatus = "pending" | "running" | "done" | "failed" | "missed";

/** 执行报告（§10.7；不含工具调用原文）。 */
export interface AutomationReportView {
  status?: string;
  partial_due_to_credit?: boolean;
  planned_at?: string;
  started_at?: string;
  finished_at?: string;
  queued_ms?: number;
  credits_consumed?: number;
  failure_reason?: string;
  summary?: string;
  rerun_of?: string | null;
}

/** 执行记录视图（§10.10；不含触发键与指令快照）。 */
export interface AutomationOccurrenceView {
  id: string;
  task_id: string;
  task_name: string;
  task_deleted: boolean;
  trigger_type: string;
  planned_at: string;
  started_at: string | null;
  finished_at: string | null;
  status: AutomationOccurrenceStatus;
  session_id: string | null;
  rerun_of: string | null;
  missed_count: number;
  covered_from: string | null;
  covered_through: string | null;
  report: AutomationReportView | null;
}

/** 内置模板视图（§10.10；default_schedule 为空表示单次模板需用户选择时间）。 */
export interface AutomationTemplateView {
  id: string;
  title: string;
  description: string;
  icon: string;
  default_schedule: AutomationSchedule | null;
  default_schedule_text: string;
  default_prompt: string;
}

/** 侧栏会话行视图（内核 GET /v1/chat/sessions 聚合＋main composeSidebar；
 * delete_block_reason=in_flight/editing/settling/null 供删除置灰展示）。 */
export interface SidebarSessionView {
  session_id: string;
  agent_id: string;
  name: string;
  updated_at: string;
  /** 五态展示（running＋waiting 折叠为 awaiting_confirmation；sending 为受理未开轮）。 */
  status: "idle" | "sending" | "running" | "awaiting_confirmation" | "failed";
  model: string;
  delete_block_reason?: string | null;
  /** 状态通道同轴字段（§8.17.4；种子与推送共用修订号，按较大值合并）。 */
  phase?: SessionStatusItem["phase"];
  waiting?: boolean;
  status_revision?: number;
  unread_position?: string | null;
  last_terminal_state?: SessionTerminalState | null;
  /** 未查看标记：终态位置不等于已读位置且会话未打开（已读位置由主进程按账号持久化）。 */
  unread?: boolean;
  /** 已绑定的空间（含默认空间）：工作区文件面板据此定位会话工作目录；未绑定不携带。 */
  space_id?: string;
}

/** 侧栏空间节点视图（含该空间会话；US-CLI-16 下组；session_count 为内核透传计数）。 */
export interface SidebarSpaceView {
  space_id: string;
  name: string;
  icon: string | null;
  color: string | null;
  sessions: SidebarSessionView[];
  session_count?: number;
}

export type KbState = "idle" | "processing" | "attention";
export type KbDocState = "processing" | "ready" | "failed";
export type KbDocErrorCode =
  | "unreadable"
  | "scanned"
  | "timeout"
  | "quota"
  | "service"
  | "unknown";

export interface KbCard {
  kb_id: string;
  name: string;
  description: string;
  doc_count: number;
  created_at: string;
  updated_at: string;
  state: KbState;
}

export interface KbCreateReadiness {
  ready: boolean;
}

export interface KbDocsResult {
  docs: KbDocRun[];
  /** 文档摘要/库简介重算是否在途（完成后前端刷新库简介）。 */
  summary_pending?: boolean;
}

export interface KbDocRun {
  doc_id: string;
  filename: string;
  size: number;
  content_type: string | null;
  state: KbDocState;
  error_code: KbDocErrorCode | null;
  error_detail: string | null;
  /** 文档摘要（未生成或生成失败为空串；US-CLI-208）。 */
  summary: string;
  created_at: string;
  updated_at: string;
}

export interface KbImportResult {
  runs: KbDocRun[];
}

/** 知识库改名输入（PATCH /v1/kb/{id}；库名允许重复；简介由内核自动维护）。 */
export interface KbUpdateInput {
  kb_id: string;
  name?: string;
}

/** 空间绑定知识库项（GET /v1/spaces/{id}/kbs；只展示库名与文档数）。 */
export interface SpaceKbView {
  kb_id: string;
  name: string;
  doc_count: number;
}

/** 知识库已绑定的工作空间（GET /v1/kb/{id}/spaces）。 */
export interface KbSpaceView {
  space_id: string;
  name: string;
}

/** 知识库文档引用（文档操作 IPC 通道的统一入参）。 */
export interface KbDocRef {
  kb_id: string;
  doc_id: string;
}

/** 内核下发的支持文档类型（供添加文档选择器过滤）。 */
export interface KbSupportedTypes {
  media_types: string[];
  extensions: string[];
}

/** 文档文本视图（不可解析格式回抛 KB_DOC_TEXT_UNAVAILABLE）。 */
export interface KbDocText {
  text: string;
  text_size: number;
}

/** 失败文档重试结果（doc_id 为重传后的新标识）。 */
export interface KbRetryResult {
  doc_id: string;
  state: "processing" | "ready" | "failed";
}

/** 下载结果（保存对话框只在主进程；取消不算失败）。 */
export interface KbDownloadResult {
  saved: boolean;
  path: string | null;
  canceled: boolean;
  detail?: string;
}

/** 受限预览会话签发结果（uwork-preview host kb，五分钟有效，按访问续期）。 */
export interface KbPreviewDocResult {
  url: string;
  expires_at: string;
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
  supports_thinking: boolean | null;
  thinking_forced: boolean;
  is_available: boolean;
  unavailable_reason: string | null;
  display_group: string | null;
  sort_order: number;
  default_level: string | null;
  thinking_levels?: string[] | null;
  default_window_tokens: number | null;
  level_map: Record<string, unknown>;
  price: ModelPrice | null;
  slider_bounds: [number, number] | null;
  has_official_card: boolean;
  source?: "platform" | "custom";
  credential_id?: string;
  credential_type?: string;
  upstream_model?: string;
  /** 平台行由云端下发的模型能力标签（null/缺省＝上游未提供）；自定义行按用途映射。 */
  capabilities?: string[] | null;
  /** 自定义行用途（chat／embedding／decision）；平台行缺省。 */
  purpose?: "chat" | "embedding" | "decision";
  /** 平台行模型描述用途（chat/embedding/rerank/decision/unknown）；unknown 一律 fail-closed 不入任何模型面。 */
  model_purpose?: "chat" | "embedding" | "rerank" | "decision" | "unknown";
  billing_profile?: "chat_token" | "embedding_input" | "rerank_input" | "decision_input" | "unknown";
  embedding_dimension_options?: number[];
  embedding_dimension_default?: number | null;
  dimensions?: number | null;
}

export interface ModelPrice {
  rate_version: number;
  input_uncached_credits_per_mtok?: string;
  output_credits_per_mtok?: string;
  cache_read_credits_per_mtok?: string;
  cache_write_credits_per_mtok?: string;
  thinking_output_credits_per_mtok?: string | null;
  min_charge_credits?: string;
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
  amount?: string | number;
  remaining: string | number;
  expires_at: string | null;
  plan_snapshot_id?: string | null;
  source_group?: string;
  exhausted?: boolean;
}

export interface BalanceSourceGroupView {
  source_group: string;
  amount: string | number;
  remaining: string | number;
  lot_count: number;
}

/** 余额卡数据源（US-CLI-43/44）：余额＋有效批次摘要只读（GET /api/v1/me/balance）。
 * balance 实测为 BigDecimal 序列化的 JSON number，字符串仅为兼容口径。 */
export interface BalanceView {
  account_id: string;
  balance: string | number;
  lots: CreditLotView[];
  source_groups?: BalanceSourceGroupView[];
}

/** 账本流水分页（GET /api/v1/me/ledger；US-CLI-43⑨ 明细页数据源）。 */
export interface LedgerEntryView {
  row_key?: string;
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

/** 忙闲时段平台价条目（GET /api/v1/pricing；只含平台价，不含原价/系数/兑换比例）。 */
export interface PricingTimeBandView {
  band_name: string;
  band_start: string;
  band_end: string;
  weekdays: number[];
  input_uncached_credits_per_mtok: string;
  cache_read_credits_per_mtok: string;
  cache_write_credits_per_mtok: string;
  output_credits_per_mtok: string;
  thinking_output_credits_per_mtok: string | null;
}

/** 阶梯平台价条目（按单次请求输入长度分档）。 */
export interface PricingTierView {
  up_to_input_tokens: number;
  input_uncached_credits_per_mtok: string;
  cache_read_credits_per_mtok: string;
  cache_write_credits_per_mtok: string;
  output_credits_per_mtok: string;
  thinking_output_credits_per_mtok: string | null;
}

/** 当前平台价视图（四维平台价＋可选思考模式输出价＋最低费＋阶梯/忙闲时段平台价＋跨模型相对消耗参考）。 */
export interface ModelPriceView {
  model_id: string;
  provider: string;
  rate_version: number;
  effective_from: string;
  effective_to: string | null;
  input_uncached_credits_per_mtok: string;
  cache_read_credits_per_mtok: string;
  cache_write_credits_per_mtok: string;
  output_credits_per_mtok: string;
  thinking_output_credits_per_mtok: string | null;
  min_charge_credits: string;
  reference_multiplier: number | string | null;
  tiers: PricingTierView[];
  time_bands: PricingTimeBandView[];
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
  input_uncached_credits_per_mtok: string;
  cache_read_credits_per_mtok: string;
  cache_write_credits_per_mtok: string;
  output_credits_per_mtok: string;
  thinking_output_credits_per_mtok: string | null;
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
  currency?: string;
  out_trade_no: string;
  code_url?: string;
  payment?: Record<string, unknown>;
  conflict_reason?: string | null;
}

/** 结算轮分页视图（§5.14.1；GET /api/v1/me/billing/rounds）。 */
export interface RoundUsageItemView {
  reply_id: string;
  session_id: string | null;
  round_kind: "chat" | "auxiliary" | string;
  status: string;
  execution_state: string;
  occurred_at: string;
  opened_at: string;
  settled_at: string | null;
  finished_reason: string | null;
  stop_reason: string | null;
  settled_credits: string | number;
  platform_covered_credits: string | number;
  models: string[];
  precision_summary: "final" | "estimated" | "mixed" | "unknown" | string;
}

export interface RoundsView {
  page: number;
  size: number;
  total: number;
  items: RoundUsageItemView[];
}

/** 本人个人订单分页视图（§5.14.1；GET /api/v1/me/orders）。 */
export interface PersonalOrderView {
  id: string;
  plan_snapshot_id: string;
  plan_name: string;
  plan_code?: string;
  billing_cycle: string;
  amount: string | number;
  currency: string;
  status: string;
  order_type: string;
  created_at: string;
  paid_at: string | null;
  conflict_reason: string | null;
}

export interface PersonalOrdersView {
  page: number;
  size: number;
  total: number;
  items: PersonalOrderView[];
}

export interface SessionLookupItemView {
  session_id: string;
  agent_id: string;
  title: string;
}

export const authApi = (): UworkBridge["auth"] => window.uwork.auth;

/** 工作空间行（内核 GET /v1/spaces 投影；kind 供左侧两组分组，§8.6）。
 * session_count＝内核透传计数（含已归档会话，删除确认展示口径 §14.6）。 */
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
  session_count?: number;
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

/** 记忆分类（US-CLI-21；§8.7）：digest 三桶（约定/操作流程/知识摘录）＋会话记录 daily。 */
export type MemoryCategory = "personal" | "procedure" | "wiki" | "daily";

/** 可新建的记忆分类（仅 digest 三桶）。 */
export type MemoryDigestCategory = Exclude<MemoryCategory, "daily">;

/** 记忆条目列表投影（不含正文与记忆库物理路径；id 为 vault 相对路径）。 */
export interface MemoryEntryView {
  id: string;
  category: MemoryCategory;
  title: string;
  description: string;
  date: string | null;
  updated_at: string;
}

/** 记忆条目详情（原文含 frontmatter 与版本标识 mtime）。 */
export interface MemoryEntryDetail extends MemoryEntryView {
  content: string;
  mtime: string;
}

export interface MemoryCreatePayload {
  category: MemoryDigestCategory;
  title: string;
  content: string;
  description?: string;
}

export interface MemorySavePayload {
  id: string;
  content: string;
  baseMtime: string;
}

/** 条目写操作结果：文件成功即 ok；索引重建失败只标注不回滚。 */
export interface MemoryMutationResult {
  ok: boolean;
  indexUpdated: boolean;
  indexError?: string;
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
