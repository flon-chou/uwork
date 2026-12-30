import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { StreamEnvelope, StreamEvent } from "../shared/chat-events";
import type { SessionNotice, SessionStatusEvent } from "../shared/session-status";
import { RENDERER_ERROR_CHANNEL } from "../shared/renderer-error";
import type { RendererErrorReport } from "../shared/renderer-error";
import { createDropPasteHandlers } from "./chat-drop-zone";

// 冷启动补投缓冲（整改 T13）：preload 先于页面脚本执行——渲染层挂载前派发的 token
// 缓存于此，invite.onToken 首次订阅即补发（与主进程缓冲配合关闭挂载竞态）。
interface WorkspaceCreateOptions {
  icon?: string;
  color?: string;
  folder?: { real_path: string; confirmed: boolean };
}

interface WorkspaceUpdatePatch {
  name?: string;
  icon?: string;
  color?: string;
}

interface MemoryCreatePayload {
  category: "personal" | "procedure" | "wiki";
  title: string;
  content: string;
  description?: string;
}

interface MemorySavePayload {
  id: string;
  content: string;
  baseMtime: string;
}

interface CustomModelCreateInput {
  label: string;
  provider: string;
  protocol: string;
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
  purpose: "chat" | "embedding";
  dimensions: number | null;
}

let earlyTokens: string[] = [];
ipcRenderer.on("invite:token", (_e, token: string) => {
  earlyTokens.push(token);
});

// —— 附件限定区 drop/paste（聊天窗口重设计 Task 9；设计 §13.1；修复域 D1 文档级拦截）——
// 纯逻辑在 ./chat-drop-zone：文件拖拽无论落点一律 preventDefault（杜绝 Chromium 拖入即
// 整窗导航、preload 重注入把 window.uwork 暴露给被拖入文件的脚本）；附件路径解析与注册
// 仍只在限定区内发生。Electron 能力经 deps 注入：webUtils 解析路径、IPC 注册路径数组
// （owner 由 main 持有，路径策略判定全部留在 main/内核）。
const ATTACHMENT_ZONE_SELECTOR = "[data-chat-dropzone],[data-chat-composer]";

function inAttachmentZone(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ATTACHMENT_ZONE_SELECTOR) !== null;
}

function resolvePathForFile(file: File): string | null {
  try {
    return webUtils.getPathForFile(file);
  } catch {
    return null; // 无磁盘路径（空 File）拒绝
  }
}

let attachmentDropPasteInstalled = false;

/** 装载限定区 drop/paste 监听（preload 模块级一次；测试可直接调用）。 */
export function installChatAttachmentDropPaste(): void {
  if (attachmentDropPasteInstalled || typeof document === "undefined") return;
  attachmentDropPasteInstalled = true;
  const handlers = createDropPasteHandlers({
    isInZone: inAttachmentZone,
    resolvePath: resolvePathForFile,
    registerPaths: (paths) => {
      void ipcRenderer.invoke("attachments:addPaths", paths);
    },
  });
  document.addEventListener("dragover", handlers.dragover);
  document.addEventListener("drop", handlers.drop);
  document.addEventListener("paste", handlers.paste);
}

installChatAttachmentDropPaste();

const api = {
  auth: {
    getAuthConfig: () => ipcRenderer.invoke("auth:getAuthConfig"),
    requestCode: (email: string, humanVerificationToken?: string) =>
      ipcRenderer.invoke("auth:requestCode", email, humanVerificationToken),
    register: (payload: { email: string; code: string; password: string }) =>
      ipcRenderer.invoke("auth:register", payload),
    login: (payload: { email: string; password: string }) =>
      ipcRenderer.invoke("auth:login", payload),
    // T03 命名操作：恢复/登出只返回账号展示信息与就绪/失败状态（§3.2 IPC 边界；
    // renderer 拿不到 access/refresh/私钥/票据密钥）
    restore: () => ipcRenderer.invoke("auth:restore"),
    getLastAccount: () => ipcRenderer.invoke("auth:getLastAccount"),
    logout: () => ipcRenderer.invoke("auth:logout"),
    reset: (email: string, humanVerificationToken?: string) =>
      ipcRenderer.invoke("auth:reset", email, humanVerificationToken),
    resetConfirm: (payload: { token: string; new_password: string }) =>
      ipcRenderer.invoke("auth:resetConfirm", payload),
  },
  app: {
    dataRoot: () => ipcRenderer.invoke("app:dataRoot"),
  },
  // 渲染层错误摘要：仅单方法上报白名单字段（错误名/首帧/路由），不接正文与整段栈
  diagnostics: {
    reportRendererError: (report: RendererErrorReport) =>
      ipcRenderer.invoke(RENDERER_ERROR_CHANNEL, report),
  },
  // 阶段 4 T13：邀请链与组织域（白名单 IPC；仅 token 透传、无凭据出入渲染层）
  invite: {
    registerInvited: (payload: { token: string; password: string }) =>
      ipcRenderer.invoke("invite:registerInvited", payload),
    accept: (token: string) => ipcRenderer.invoke("invite:accept", token),
    onToken: (listener: (token: string) => void) => {
      // 冷启动补投：早于本订阅到达的 token 已缓冲，订阅即补发（仅一次）
      const buffered = earlyTokens;
      earlyTokens = [];
      for (const token of buffered) listener(token);
      const handler = (_e: Electron.IpcRendererEvent, token: string) => {
        // 常驻缓冲与本订阅同收该事件：清缓冲防重复补发
        earlyTokens = [];
        listener(token);
      };
      ipcRenderer.on("invite:token", handler);
      return () => ipcRenderer.removeListener("invite:token", handler);
    },
  },
  // T-b03 能力市场消费面（白名单 IPC；安装编排经主进程，无凭据出入渲染层）
  capabilities: {
    market: (kind: string) => ipcRenderer.invoke("capabilities:market", kind),
    installed: () => ipcRenderer.invoke("capabilities:installed"),
    // hooks 统一清单（§3.20.8：用户级＋插件双源，来源标注＋事件→handler 明细＋skipped）
    hooks: () => ipcRenderer.invoke("capabilities:hooks"),
    // 用户级 hooks 读面/整份保存（§3.18 GET/PUT /v1/capabilities/hooks/user）
    hooksUser: () => ipcRenderer.invoke("capabilities:hooks-user"),
    hooksUserSave: (payload: { hooks: Record<string, unknown>; state: Record<string, boolean> }) =>
      ipcRenderer.invoke("capabilities:hooks-user-save", payload),
    // 插件 hooks 正文只读预览（§3.18 GET /v1/capabilities/{plugin_id}/hooks）
    hooksPluginBody: (pluginId: string) =>
      ipcRenderer.invoke("capabilities:hooks-plugin-body", pluginId),
    // 消费面分类字典（§3.17；仅 published 分类，code/label/sort_order）
    marketCategories: (kind: string) =>
      ipcRenderer.invoke("capabilities:marketCategories", kind),
    references: (input: { owner_type: "draft" | "session"; owner_id: string; space_id?: string }) =>
      ipcRenderer.invoke("capabilities:references", input),
    // C7：已安装详情（内核读本地安装目录；内容/凭证键态/组件回渲染层，零凭证值）
    detail: (capabilityId: string) =>
      ipcRenderer.invoke("capabilities:detail", capabilityId),
    // T1-6：市场版本入口内容（主进程代理云端 C2 公开端点；内容为制品公开材料，零凭证值）
    versionContent: (capabilityId: string, version: string) =>
      ipcRenderer.invoke("capabilities:versionContent", capabilityId, version),
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      ipcRenderer.invoke("capabilities:install", item),
    // F：导入面（选择框在主进程；传输暂存零解析，预览解析单源在内核）
    importPreview: (mode: "zip" | "directory") =>
      ipcRenderer.invoke("capabilities:importPreview", mode),
    import: (input: {archive_path: string; kind: string; display_name?: string}) =>
      ipcRenderer.invoke("capabilities:import", input),
    // 连接器手动注册（§3.12.1 custom form；只传键名，值走钥匙串）
    custom: (input: {
      kind: "connector";
      display_name: string;
      mcp_type: "stdio" | "http";
      command?: string;
      args?: string[];
      url?: string;
      env_keys?: string[];
    }) => ipcRenderer.invoke("capabilities:custom", input),
    uninstall: (capabilityId: string) =>
      ipcRenderer.invoke("capabilities:uninstall", capabilityId),
    orphans: () => ipcRenderer.invoke("capabilities:orphans"),
    cleanupOrphans: (input: {
      capability_ids: string[];
      confirmed: boolean;
      scope?: "device" | "account";
    }) => ipcRenderer.invoke("capabilities:cleanupOrphans", input),
    rollback: (capabilityId: string, version: string) =>
      ipcRenderer.invoke("capabilities:rollback", capabilityId, version),
    setEnabled: (capabilityId: string, enabled: boolean, spaceId?: string | null) =>
      ipcRenderer.invoke("capabilities:setEnabled", capabilityId, enabled, spaceId ?? null),
    // D10a：能力资产图标（主进程持登录态取图标资产 → 数据 URL；失败回退 null）
    iconDataUrl: (iconKey: string) =>
      ipcRenderer.invoke("capabilities:iconDataUrl", iconKey),
    // C2：连接器凭证授权三态（只回键名/状态/更新时间，零回显值；§3.10 D12）
    secrets: {
      list: (capabilityId?: string | null) =>
        ipcRenderer.invoke("capabilities:secrets:list", capabilityId ?? null),
      set: (input: { capability_id: string; key_ref: string; value: string }) =>
        ipcRenderer.invoke("capabilities:secrets:set", input),
      revoke: (input: { capability_id: string; key_ref: string }) =>
        ipcRenderer.invoke("capabilities:secrets:revoke", input),
    },
  },
  // T-b08 专家域（白名单 IPC；人设只在内核内存，不经渲染层）
  experts: {
    market: () => ipcRenderer.invoke("experts:market"),
    installed: () => ipcRenderer.invoke("experts:installed"),
    install: (expertId: string) => ipcRenderer.invoke("experts:install", expertId),
    uninstall: (expertId: string, purge: boolean) =>
      ipcRenderer.invoke("experts:uninstall", expertId, purge),
    versionCheck: (pairs: {expert_id: string; definition_version: number}[]) =>
      ipcRenderer.invoke("experts:versionCheck", pairs),
  },
  org: {
    me: () => ipcRenderer.invoke("org:me"),
    detail: (orgId: string) => ipcRenderer.invoke("org:detail", orgId),
    spaces: (orgId: string, since?: string) => ipcRenderer.invoke("org:spaces", orgId, since),
    createSpace: (orgId: string, name: string) =>
      ipcRenderer.invoke("org:createSpace", orgId, name),
    leave: (orgId: string) => ipcRenderer.invoke("org:leave", orgId),
  },
  // 阶段 5 T-d03：个人计费面（白名单 IPC；只读余额与批次摘要，无凭据出入渲染层）
  billing: {
    balance: () => ipcRenderer.invoke("billing:balance"),
    // T-d05：公开定价（免登录只读；三处倍率展示同源）
    pricing: () => ipcRenderer.invoke("billing:pricing"),
    // T-d01：公开套餐（游客可浏览）＋下单与订单轮询（购买登录态）
    plans: () => ipcRenderer.invoke("billing:plans"),
    createOrder: (body: { plan_id: string; config_version: number }) =>
      ipcRenderer.invoke("billing:createOrder", body),
    getOrder: (orderId: string) => ipcRenderer.invoke("billing:getOrder", orderId),
    // T-d02：个人订阅卡（读/自动续费开关/退订）
    subscription: () => ipcRenderer.invoke("billing:subscription"),
    setAutoRenew: (enabled: boolean) => ipcRenderer.invoke("billing:setAutoRenew", enabled),
    cancelSubscription: () => ipcRenderer.invoke("billing:cancelSubscription"),
    // 消费明细分页（from/to/type 过滤）、结算轮分页、个人订单分页与原订单续付
    ledger: (params?: { page?: number; size?: number; from?: string; to?: string; type?: string }) =>
      ipcRenderer.invoke("billing:ledger", params),
    rounds: (params?: {
      page?: number; size?: number; from?: string; to?: string; model_id?: string; kind?: string;
    }) => ipcRenderer.invoke("billing:rounds", params),
    orders: (params?: { page?: number; size?: number; status?: string }) =>
      ipcRenderer.invoke("billing:orders", params),
    recreatePayment: (orderId: string) =>
      ipcRenderer.invoke("billing:recreatePayment", orderId),
  },
  // 阶段 5 T-d07：设备级设置（settings.device.json，schema v2 外观 selection）＋泳道 c 模型偏好（M-4 收口：
  // 内核 /v1/models 合并视图＋云端偏好读写；断网回退快照带 cached_at 标注）
  settings: {
    getAppearance: () => ipcRenderer.invoke("settings:getAppearance"),
    setAppearance: (selection: string) => ipcRenderer.invoke("settings:setAppearance", selection),
    getFontSize: () => ipcRenderer.invoke("settings:getFontSize"),
    setFontSize: (size: string) => ipcRenderer.invoke("settings:setFontSize", size),
    getChatDisplay: () => ipcRenderer.invoke("settings:getChatDisplay"),
    setChatDisplay: (payload: { expand_running_detail: boolean }) =>
      ipcRenderer.invoke("settings:setChatDisplay", payload),
    models: () => ipcRenderer.invoke("settings:models"),
    getLastModel: () => ipcRenderer.invoke("settings:getLastModel"),
    setLastModel: (modelId: string) => ipcRenderer.invoke("settings:setLastModel", modelId),
    getLastPermissionMode: () => ipcRenderer.invoke("settings:getLastPermissionMode"),
    setLastPermissionMode: (mode: string) => ipcRenderer.invoke("settings:setLastPermissionMode", mode),
    getSidebarCollapsed: () => ipcRenderer.invoke("settings:getSidebarCollapsed"),
    setSidebarCollapsed: (collapsed: boolean) => ipcRenderer.invoke("settings:setSidebarCollapsed", collapsed),
    preferences: () => ipcRenderer.invoke("settings:preferences"),
    savePreferences: (payload: {
      defaults: Record<string, unknown>;
      overrides: Record<string, unknown>;
    }) => ipcRenderer.invoke("settings:savePreferences", payload),
  },
  // 基础设置域（§11.18.2 通道登记唯一真源）：通用/存储/快捷键/通知
  basic: {
    getGeneral: () => ipcRenderer.invoke("settings:getGeneral"),
    setCloseAction: (action: string) => ipcRenderer.invoke("settings:setCloseAction", action),
    setOpenAtLogin: (enabled: boolean) => ipcRenderer.invoke("settings:setOpenAtLogin", enabled),
    dismissCloseHint: () => ipcRenderer.invoke("settings:dismissCloseHint"),
    getStorage: () => ipcRenderer.invoke("settings:getStorage"),
    chooseDefaultDirectory: () => ipcRenderer.invoke("settings:chooseDefaultDirectory"),
    resetDefaultDirectory: () => ipcRenderer.invoke("settings:resetDefaultDirectory"),
    openDirectory: (kind: string) => ipcRenderer.invoke("settings:openDirectory", kind),
    getShortcuts: () => ipcRenderer.invoke("settings:getShortcuts"),
    setShortcuts: (payload: { overrides: Record<string, string | null>; send_mode: string }) =>
      ipcRenderer.invoke("settings:setShortcuts", payload),
    resetShortcuts: () => ipcRenderer.invoke("settings:resetShortcuts"),
    resetShortcut: (commandId: string) => ipcRenderer.invoke("settings:resetShortcut", commandId),
    getNotifications: () => ipcRenderer.invoke("settings:getNotifications"),
    setNotifications: (payload: {
      enabled?: boolean;
      enabled_types?: string[];
      dnd_window?: { start: string; end: string } | null;
    }) => ipcRenderer.invoke("settings:setNotifications", payload),
    testNotification: () => ipcRenderer.invoke("settings:testNotification"),
  },
  // 个人偏好域（账号级本机，仅当前账号；内核 /v1/personal-preference 票据通道）
  personalPreference: {
    get: () => ipcRenderer.invoke("personalPreference:get"),
    save: (payload: { enabled: boolean; content: string }) =>
      ipcRenderer.invoke("personalPreference:save", payload),
  },
  // 本地数据域（US-CLI-52；§11.18.6）：统计、单清与当前账号清除
  localData: {
    get: () => ipcRenderer.invoke("settings:getLocalData"),
    clear: (payload: { kind: string; confirmed: boolean }) =>
      ipcRenderer.invoke("settings:clearLocalData", payload),
    getClear: () => ipcRenderer.invoke("settings:getLocalDataClear"),
    continueClear: (operationId: string) =>
      ipcRenderer.invoke("settings:continueLocalDataClear", { operation_id: operationId }),
    stopClear: (operationId: string) =>
      ipcRenderer.invoke("settings:stopLocalDataClear", { operation_id: operationId, confirmed: true }),
  },
  // 外壳动作（US-CLI-55；§11.2）：托盘菜单与后台关闭提示经同一通道下发
  shell: {
    onNewTask: (listener: () => void) => {
      const handler = () => listener();
      ipcRenderer.on("app:new-task", handler);
      return () => ipcRenderer.removeListener("app:new-task", handler);
    },
    onOpenSettings: (listener: () => void) => {
      const handler = () => listener();
      ipcRenderer.on("app:open-settings", handler);
      return () => ipcRenderer.removeListener("app:open-settings", handler);
    },
    onCloseHint: (listener: (payload: { message: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { message: string }) => listener(data);
      ipcRenderer.on("app:close-hint", handler);
      return () => ipcRenderer.removeListener("app:close-hint", handler);
    },
  },
  // 退出检查：主进程请求未保存文件摘要，渲染层按 request_id 回应（§11.18.2）
  exitCheck: {
    onRequest: (listener: (request: { request_id: string; window_id: number; account_id: string | null }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { request_id: string; window_id: number; account_id: string | null }) =>
        listener(data);
      ipcRenderer.on("app:exit-check-request", handler);
      return () => ipcRenderer.removeListener("app:exit-check-request", handler);
    },
    respond: (summary: unknown) => ipcRenderer.invoke("app:exit-check-response", summary),
  },
  // 窗口态：全屏判定走官方 isFullScreen＋enter/leave-full-screen 事件（窗口态 IPC，window-ipc.ts）
  window: {
    isFullScreen: () => ipcRenderer.invoke("window:isFullScreen"),
    onFullscreenChanged: (listener: (fullscreen: boolean) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, fullscreen: boolean) => listener(fullscreen);
      ipcRenderer.on("window:fullscreen-changed", handler);
      return () => ipcRenderer.removeListener("window:fullscreen-changed", handler);
    },
  },
  customModels: {
    list: () => ipcRenderer.invoke("customModels:list"),
    providers: () => ipcRenderer.invoke("customModels:providers"),
    probe: (input: { base_url: string; protocol: string; api_key: string }) =>
      ipcRenderer.invoke("customModels:probe", input),
    create: (input: CustomModelCreateInput) => ipcRenderer.invoke("customModels:create", input),
    update: (input: { id: string; patch: Record<string, unknown> }) =>
      ipcRenderer.invoke("customModels:update", input),
    remove: (id: string) => ipcRenderer.invoke("customModels:remove", id),
  },
  // 阶段 5 T-d08：应用内更新（发现仅提示；下载与安装均用户手动触发）
  updater: {
    status: () => ipcRenderer.invoke("updater:status"),
    checkNow: () => ipcRenderer.invoke("updater:checkNow"),
    download: () => ipcRenderer.invoke("updater:download"),
    installConfirmed: () => ipcRenderer.invoke("updater:installConfirmed"),
    onEvent: (listener: (event: { event: string; payload: Record<string, unknown> }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { event: string; payload: Record<string, unknown> }) =>
        listener(data);
      ipcRenderer.on("updater:event", handler);
      return () => ipcRenderer.removeListener("updater:event", handler);
    },
  },
  // 阶段 5 T-a02：工作空间域（白名单 IPC；内核本地 /v1/spaces 票据通道，§8.13）
  workspace: {
    list: () => ipcRenderer.invoke("workspace:list"),
    pickFolder: () => ipcRenderer.invoke("workspace:pickFolder"),
    create: (name: string, options?: WorkspaceCreateOptions) =>
      ipcRenderer.invoke("workspace:create", name, options),
    update: (spaceId: string, patch: WorkspaceUpdatePatch) =>
      ipcRenderer.invoke("workspace:update", spaceId, patch),
    convertDefault: (spaceId: string) =>
      ipcRenderer.invoke("workspace:convertDefault", spaceId),
    archive: (spaceId: string) => ipcRenderer.invoke("workspace:archive", spaceId),
    listArchived: () => ipcRenderer.invoke("workspace:listArchived"),
    restore: (spaceId: string) => ipcRenderer.invoke("workspace:restore", spaceId),
    listArchivedSessions: () => ipcRenderer.invoke("workspace:listArchivedSessions"),
    archiveSession: (sessionId: string) => ipcRenderer.invoke("workspace:archiveSession", sessionId),
    restoreSession: (sessionId: string) => ipcRenderer.invoke("workspace:restoreSession", sessionId),
    // Task 18：永久删除代理（204 即成功；确认体由 main 组装，不透传 renderer 内部明细）
    deleteSession: (sessionId: string) => ipcRenderer.invoke("workspace:deleteSession", sessionId),
    deleteSpace: (spaceId: string) => ipcRenderer.invoke("workspace:deleteSpace", spaceId),
    // 阶段 5 T-a03：文件夹绑定域（追加段）
    folders: (spaceId: string) => ipcRenderer.invoke("workspace:folders", spaceId),
    bindFolder: (spaceId: string, realPath: string, confirmed: boolean) =>
      ipcRenderer.invoke("workspace:bindFolder", spaceId, realPath, confirmed),
    setPrimary: (spaceId: string, folderId: string) =>
      ipcRenderer.invoke("workspace:setPrimary", spaceId, folderId),
    unbind: (spaceId: string, folderId: string) =>
      ipcRenderer.invoke("workspace:unbind", spaceId, folderId),
    // 知识库绑定（US-CLI-206；§8.13；2026-12-25）
    listKbs: (spaceId: string) =>
      ipcRenderer.invoke("workspace:listKbs", { space_id: spaceId }),
    bindKb: (spaceId: string, kbId: string) =>
      ipcRenderer.invoke("workspace:bindKb", { space_id: spaceId, kb_id: kbId }),
    unbindKb: (spaceId: string, kbId: string) =>
      ipcRenderer.invoke("workspace:unbindKb", { space_id: spaceId, kb_id: kbId }),
    // 记忆页与手动 dream 整理（US-CLI-21；§8.7/§8.13）：scope 为记忆作用域 default 或空间 id
    memories: (scope: string) => ipcRenderer.invoke("workspace:memories", scope),
    memoryEntry: (scope: string, entryId: string) =>
      ipcRenderer.invoke("workspace:memoryEntry", scope, entryId),
    createMemory: (scope: string, payload: MemoryCreatePayload) =>
      ipcRenderer.invoke("workspace:createMemory", scope, payload),
    saveMemory: (scope: string, payload: MemorySavePayload) =>
      ipcRenderer.invoke("workspace:saveMemory", scope, payload),
    deleteMemory: (scope: string, entryId: string) =>
      ipcRenderer.invoke("workspace:deleteMemory", scope, entryId),
    clearMemories: (scope: string) =>
      ipcRenderer.invoke("workspace:clearMemories", scope),
    dream: (scope: string) => ipcRenderer.invoke("workspace:dream", scope),
  },
  // 阶段 5 T-a07 → 聊天窗口重设计 Task 10/12：chat 域＝内核产品代理＋官方 SSE 代际 relay。
  // T12 收敛：prepareDraft/ensureSession/modelConfig 410 过渡与旧 onEvent 双参回调删除；
  // open/close 只留对象形状，语义与 api.ts 一致。
  chat: {
    /** 单次幂等发送（内核 POST /v1/chat/send）。 */
    send: (input: unknown) => ipcRenderer.invoke("chat:send", input),
    snapshot: (sessionId: string) => ipcRenderer.invoke("chat:snapshot", sessionId),
    history: (input: { sessionId: string; before?: string; limit?: number }) =>
      ipcRenderer.invoke("chat:history", input),
    getRound: (sessionId: string, replyId: string) =>
      ipcRenderer.invoke("chat:getRound", sessionId, replyId),
    resume: (input: {
      session_id: string; agent_id: string; reply_id: string;
      decisions: Array<{ tool_call_id: string; request_digest: string; confirmed: boolean }>;
    }) => ipcRenderer.invoke("chat:resume", input),
    lookupSessions: (sessionIds: string[]) =>
      ipcRenderer.invoke("chat:lookupSessions", sessionIds),
    /** AskUser 问答原子回投（五轮反馈 §10.6；载荷 agent_id/reply_id/answers）。 */
    answer: (input: {
      session_id: string; agent_id: string; reply_id: string;
      results: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other?: string | null }>;
  }>;
    }) => ipcRenderer.invoke("chat:answer", input),
    interrupt: (sessionId: string, agentId: string) =>
      ipcRenderer.invoke("chat:interrupt", sessionId, agentId),
    reconcile: (clientMessageId: string) =>
      ipcRenderer.invoke("chat:reconcile", clientMessageId),
    /** 编辑截断重发（Task 15 端点；独立桥成员，不并入 chat:send）。 */
    editAndResend: (input: unknown) => ipcRenderer.invoke("chat:editAndResend", input),
    /** 消息级分支任务（US-CLI-215；内核 POST .../branch）。 */
    branch: (input: { sessionId: string; messageId: string; branchRequestId: string }) =>
      ipcRenderer.invoke("chat:branch", input),
    pendingDispatches: (ownerType: "draft" | "session", ownerId: string) =>
      ipcRenderer.invoke("chat:pendingDispatches", ownerType, ownerId),
    /** 单派发读取（含失活受理判定；失败落 failed＋CHAT_DISPATCH_ORPHANED/CHAT_DISPATCH_SETUP_FAILED）。 */
    getDispatch: (clientMessageId: string) =>
      ipcRenderer.invoke("chat:getDispatch", clientMessageId),
    /** 模型切换：只传 {model_id}，凭据配置留在内核。 */
    setModel: (input: { sessionId: string; model_id: string }) =>
      ipcRenderer.invoke("chat:setModel", input),
    /** 手动改名（内核 PATCH /v1/sessions/{id}/title；1–50 字素簇）。 */
    renameSession: (input: { sessionId: string; name: string }) =>
      ipcRenderer.invoke("chat:renameSession", input),
    /** 权限档切换（2026-12-01 整改轮）：值域三档由内核校验；409＝轮次运行中可切换。 */
    setPermissionMode: (input: { sessionId: string; permission_mode: "default" | "accept_edits" | "bypass" }) =>
      ipcRenderer.invoke("chat:setPermissionMode", input),
    /** 后台官方 SSE：登记代际后立即返回 {ok, stream_id, generation}，上游后台建立。 */
    open: (input: { session_id: string; agent_id: string; after?: string | null }) =>
      ipcRenderer.invoke("chat:open", input),
    /** 登记 attach：冲刷代际缓冲；代际已取消/作废返回 not_subscribed。 */
    attachReady: (streamId: string) => ipcRenderer.invoke("chat:attachReady", streamId),
    /** 显式取消：会话 ID＋代际双匹配；返回 not_loaded/not_subscribed/cancelled。 */
    close: (input: { session_id: string; stream_id: string }) =>
      ipcRenderer.invoke("chat:close", input),
    // 外链白名单（Task 9 形制；注册位迁入 main/chat.ts，仅 http/https/mailto）
    openExternal: (url: string) => ipcRenderer.invoke("chat:openExternal", url),
    // 侧栏两组列表（US-CLI-16）：内核 GET /v1/chat/sessions 聚合＋composeSidebar
    listSessions: () => ipcRenderer.invoke("chat:listSessions"),
    /** 安全事件订阅：投影后的 StreamEnvelope（stream_id/seq/event_id，§6.3）。 */
    onStream: (listener: (envelope: StreamEnvelope) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, envelope: StreamEnvelope) => listener(envelope);
      ipcRenderer.on("chat:event", handler);
      return () => ipcRenderer.removeListener("chat:event", handler);
    },
    /** 当前会话的官方团队详情（§8.14；无团队为 team:null）。 */
    team: (sessionId: string) => ipcRenderer.invoke("chat:team", sessionId),
    /** 会话挂接知识库（US-CLI-206；§8.13）：会话级显式挂接清单/整体设置。 */
    listKbs: (sessionId: string) =>
      ipcRenderer.invoke("chat:listKbs", { session_id: sessionId }),
    setKbs: (sessionId: string, kbIds: string[]) =>
      ipcRenderer.invoke("chat:setKbs", { session_id: sessionId, kb_ids: kbIds }),
    /** 附属订阅事件（§11.17.12）：信封含 Leader 来源与成员会话标识，事件为同款安全投影。 */
    onSubagentEvent: (listener: (payload: {
      leader_session_id: string; session_id: string; event: StreamEvent;
    }) => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        payload: { leader_session_id: string; session_id: string; event: StreamEvent },
      ) => listener(payload);
      ipcRenderer.on("chat:subagent-event", handler);
      return () => ipcRenderer.removeListener("chat:subagent-event", handler);
    },
    /** 会话状态通道（§11.17.9）：起停由 renderer 按账号作用域驱动，订阅与重连全在主进程。 */
    startSessionStatus: (accountId: string) =>
      ipcRenderer.invoke("chat:startSessionStatus", accountId),
    stopSessionStatus: (accountId: string) =>
      ipcRenderer.invoke("chat:stopSessionStatus", accountId),
    /** 会话已读位置（§11.17.9）：主进程按账号持久化，只读写当前账号作用域。 */
    getSessionRead: (accountId: string) => ipcRenderer.invoke("chat:getSessionRead", accountId),
    markSessionRead: (accountId: string, sessionId: string, replyId: string) =>
      ipcRenderer.invoke("chat:markSessionRead", accountId, sessionId, replyId),
    onSessionStatus: (listener: (event: SessionStatusEvent) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, event: SessionStatusEvent) => listener(event);
      ipcRenderer.on("chat:session-status", handler);
      return () => ipcRenderer.removeListener("chat:session-status", handler);
    },
    onSessionNotice: (listener: (notice: SessionNotice) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, notice: SessionNotice) => listener(notice);
      ipcRenderer.on("chat:session-notice", handler);
      return () => ipcRenderer.removeListener("chat:session-notice", handler);
    },
    onSessionOpen: (listener: (target: { session_id: string; agent_id: string }) => void) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        target: { session_id: string; agent_id: string },
      ) => listener(target);
      ipcRenderer.on("chat:session-open", handler);
      return () => ipcRenderer.removeListener("chat:session-open", handler);
    },
  },
  // 聊天窗口重设计 Task 9：附件域（白名单 IPC；renderer 只收 attachment_id 与安全元数据，
  // 路径/real_path/nonce/file_identity 不出 main——设计 §13）
  attachments: {
    setOwner: (owner: { owner_type: string; owner_id: string }) =>
      ipcRenderer.invoke("attachments:setOwner", owner),
    clearOwner: () => ipcRenderer.invoke("attachments:clearOwner"),
    pick: () => ipcRenderer.invoke("attachments:pick"),
    list: () => ipcRenderer.invoke("attachments:list"),
    // 工作区文件面板（§13.7/§13.9）：绑定空间根内逐层列目录＋点击登记为当前 owner 附件
    // （renderer 只见相对路径与安全元数据，绝对路径不出内核/main）
    listSpaceFiles: (spaceId: string, relPath: string) =>
      ipcRenderer.invoke("attachments:listSpaceFiles", spaceId, relPath),
    openSpaceFile: (spaceId: string, relPath: string) =>
      ipcRenderer.invoke("attachments:openSpaceFile", spaceId, relPath),
    validate: (attachmentId: string) => ipcRenderer.invoke("attachments:validate", attachmentId),
    remove: (attachmentId: string) => ipcRenderer.invoke("attachments:remove", attachmentId),
    cleanupOwner: () => ipcRenderer.invoke("attachments:cleanupOwner"),
    // 上传即同意：预览/系统打开直接执行（main 签发并消费单次 grant，无询问）
    preview: (attachmentId: string) => ipcRenderer.invoke("attachments:preview", attachmentId),
    // 预览面板关闭通道（main 删预览会话表项即撤销授权面）
    closePreview: (previewSessionId: string) =>
      ipcRenderer.invoke("attachments:closePreview", previewSessionId),
    openSystem: (attachmentId: string) => ipcRenderer.invoke("attachments:openSystem", attachmentId),
    download: (attachmentId: string) => ipcRenderer.invoke("attachments:download", attachmentId),
    // 在访达中显示：复用 system_open 单次 grant（main 侧签发消费后 shell.showItemInFolder）
    showInFolder: (attachmentId: string) => ipcRenderer.invoke("attachments:showInFolder", attachmentId),
    copyPath: (attachmentId: string) => ipcRenderer.invoke("attachments:copyPath", attachmentId),
    openInTerminal: (attachmentId: string) =>
      ipcRenderer.invoke("attachments:openInTerminal", attachmentId),
    // 编辑内容通道（§13.8）：正文进 renderer 的唯一受控开口，须持 main 侧编辑授权
    editContent: (attachmentId: string) => ipcRenderer.invoke("attachments:editContent", attachmentId),
    saveContent: (attachmentId: string, content: string, baseIdentity: string) =>
      ipcRenderer.invoke("attachments:saveContent", attachmentId, content, baseIdentity),
    grantPreviewNetwork: (previewSessionId: string, url: string) =>
      ipcRenderer.invoke("attachments:grantPreviewNetwork", previewSessionId, url),
    onChanged: (listener: (payload: { attachments?: unknown[] }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, payload: { attachments?: unknown[] }) => listener(payload);
      ipcRenderer.on("attachments:changed", handler);
      return () => ipcRenderer.removeListener("attachments:changed", handler);
    },
  },
  // 阶段 5 T-c07＋M-4 收口：本地知识库域（内核 /v1/kb 面，§8.13；b64 载体过 IPC）
  kb: {
    list: () => ipcRenderer.invoke("kb:list"),
    create: (payload: { name: string }) =>
      ipcRenderer.invoke("kb:create", payload),
    createReadiness: () => ipcRenderer.invoke("kb:createReadiness"),
    update: (payload: { kb_id: string; name?: string }) =>
      ipcRenderer.invoke("kb:update", payload),
    docs: (kbId: string) => ipcRenderer.invoke("kb:docs", kbId),
    importDocs: (
      kbId: string,
      files: { filename: string; content: string }[],
    ) => ipcRenderer.invoke("kb:importDocs", kbId, files),
    remove: (kbId: string, confirm: boolean) => ipcRenderer.invoke("kb:remove", kbId, confirm),
    removeDoc: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:removeDoc", payload),
    docText: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:docText", payload),
    retryDoc: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:retryDoc", payload),
    supportedTypes: () => ipcRenderer.invoke("kb:supportedTypes"),
    download: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:download", payload),
    previewDoc: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:previewDoc", payload),
    openDocExternally: (payload: { kb_id: string; doc_id: string }) =>
      ipcRenderer.invoke("kb:openDocExternally", payload),
    listSpaces: (kbId: string) =>
      ipcRenderer.invoke("kb:listSpaces", { kb_id: kbId }),
  },
  // 定时任务域（内核 /v1/automation 面；票据通道）
  automation: {
    list: (includeDeleted?: boolean) => ipcRenderer.invoke("automation:list", includeDeleted === true),
    create: (payload: {
      name: string;
      prompt: string;
      schedule: unknown;
      space_id: string;
      enabled?: boolean;
      source?: string;
      model_id?: string | null;
      expires_at?: string | null;
      output_mode?: string;
      unattended?: boolean;
    }) => ipcRenderer.invoke("automation:create", payload),
    update: (payload: {
      task_id: string;
      name?: string;
      prompt?: string;
      schedule?: unknown;
      space_id?: string;
      enabled?: boolean;
      model_id?: string | null;
      expires_at?: string | null;
      output_mode?: string;
      unattended?: boolean;
    }) => ipcRenderer.invoke("automation:update", payload),
    remove: (taskId: string) => ipcRenderer.invoke("automation:remove", taskId),
    occurrences: (payload: { limit?: number; before?: string; task_id?: string; status?: string }) =>
      ipcRenderer.invoke("automation:occurrences", payload),
    rerun: (payload: { task_id: string; occurrence_id: string; idempotency_id: string }) =>
      ipcRenderer.invoke("automation:rerun", payload),
    templates: () => ipcRenderer.invoke("automation:templates"),
    getKeepAwake: () => ipcRenderer.invoke("automation:getKeepAwake"),
    setKeepAwake: (enabled: boolean) => ipcRenderer.invoke("automation:setKeepAwake", enabled),
  },
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);

// 人机验证受控桥（T12；§3.6）：仅验证回传/取消——窗口与桥均不承载账号操作/凭据
contextBridge.exposeInMainWorld("uworkHumanVerification", {
  submit: (token: string) => ipcRenderer.send("auth:humanVerificationSubmit", token),
  cancel: () => ipcRenderer.send("auth:humanVerificationCancel"),
});
