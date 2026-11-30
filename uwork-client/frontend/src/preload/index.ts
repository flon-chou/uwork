import { contextBridge, ipcRenderer } from "electron";
import type { StreamEvent } from "../shared/chat-events";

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

interface CustomModelCreateInput {
  label: string;
  provider: string;
  protocol: string;
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
}

let earlyTokens: string[] = [];
ipcRenderer.on("invite:token", (_e, token: string) => {
  earlyTokens.push(token);
});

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
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      ipcRenderer.invoke("capabilities:install", item),
    uninstall: (capabilityId: string) =>
      ipcRenderer.invoke("capabilities:uninstall", capabilityId),
    setEnabled: (capabilityId: string, enabled: boolean) =>
      ipcRenderer.invoke("capabilities:setEnabled", capabilityId, enabled),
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
    // T-d04：消费明细分页
    ledger: (page?: number, size?: number) => ipcRenderer.invoke("billing:ledger", page, size),
  },
  // 阶段 5 T-d07：设备级设置（settings.device.json）＋泳道 c 模型偏好（M-4 收口：
  // 内核 /v1/models 合并视图＋云端偏好读写；断网回退快照带 cached_at 标注）
  settings: {
    getAppearance: () => ipcRenderer.invoke("settings:getAppearance"),
    setAppearance: (mode: string) => ipcRenderer.invoke("settings:setAppearance", mode),
    models: () => ipcRenderer.invoke("settings:models"),
    getLastModel: () => ipcRenderer.invoke("settings:getLastModel"),
    setLastModel: (modelId: string) => ipcRenderer.invoke("settings:setLastModel", modelId),
    getSidebarCollapsed: () => ipcRenderer.invoke("settings:getSidebarCollapsed"),
    setSidebarCollapsed: (collapsed: boolean) => ipcRenderer.invoke("settings:setSidebarCollapsed", collapsed),
    preferences: () => ipcRenderer.invoke("settings:preferences"),
    savePreferences: (payload: {
      defaults: Record<string, unknown>;
      overrides: Record<string, unknown>;
    }) => ipcRenderer.invoke("settings:savePreferences", payload),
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
  // 阶段 5 T-d09/T-b09：迁移引导位（只读检测）＋导入向导（泳道 b 挂接段并入）
  migration: {
    // T-d09 旧根只读检测（引导位）＋T-b09 导入向导（白名单 IPC；旧根只读在内核强制）
    hint: () => ipcRenderer.invoke("migration:hint"),
    dismissHint: () => ipcRenderer.invoke("migration:dismissHint"),
    scan: () => ipcRenderer.invoke("migration:scan"),
    import: (ids: string[]) => ipcRenderer.invoke("migration:import", ids),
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
    // 阶段 5 T-a03：文件夹绑定域（追加段）
    folders: (spaceId: string) => ipcRenderer.invoke("workspace:folders", spaceId),
    bindFolder: (spaceId: string, realPath: string, confirmed: boolean) =>
      ipcRenderer.invoke("workspace:bindFolder", spaceId, realPath, confirmed),
    setPrimary: (spaceId: string, folderId: string) =>
      ipcRenderer.invoke("workspace:setPrimary", spaceId, folderId),
    unbind: (spaceId: string, folderId: string) =>
      ipcRenderer.invoke("workspace:unbind", spaceId, folderId),
    // 阶段 5 T-a06：记忆页与 dream 双形态（追加段）
    memories: (spaceId: string) => ipcRenderer.invoke("workspace:memories", spaceId),
    deleteMemory: (spaceId: string, memoryId: string) =>
      ipcRenderer.invoke("workspace:deleteMemory", spaceId, memoryId),
    dream: (spaceId: string) => ipcRenderer.invoke("workspace:dream", spaceId),
  },
  // 阶段 5 T-a07：会话工作台（SSE 通道＋发送＋打断；§8.13 interrupt 行）＋
  // H-4 生产接线：enter＝创建/复用会话（官方 /agent/、/sessions/；可选绑定空间）
  chat: {
    prepareDraft: (options?: { spaceId?: string; modelId?: string }) =>
      ipcRenderer.invoke("chat:prepareDraft", options),
    ensureSession: (input: { draftId: string; spaceId?: string; modelId: string }) =>
      ipcRenderer.invoke("chat:ensureSession", input),
    open: (sessionId: string, agentId: string, after?: string | null) =>
      ipcRenderer.invoke("chat:open", sessionId, agentId, after),
    close: (sessionId: string) => ipcRenderer.invoke("chat:close", sessionId),
    history: (input: { sessionId: string; agentId: string; before?: string }) =>
      ipcRenderer.invoke("chat:history", input),
    setModel: (input: { sessionId: string; config: Record<string, unknown> }) =>
      ipcRenderer.invoke("chat:setModel", input),
    modelConfig: (modelId: string) => ipcRenderer.invoke("chat:modelConfig", modelId),
    send: (input: {
      sessionId?: string; draftId?: string; text: string; spaceId?: string; modelId?: string;
    }) => ipcRenderer.invoke("chat:send", input),
    interrupt: (sessionId: string, agentId: string) =>
      ipcRenderer.invoke("chat:interrupt", sessionId, agentId),
    // 侧栏两组列表（US-CLI-16）：主进程聚合官方会话×内核空间/绑定
    listSessions: () => ipcRenderer.invoke("chat:listSessions"),
    onEvent: (
      listener: (sessionId: string, event: StreamEvent) => void,
    ) => {
      const handler = (
        _e: Electron.IpcRendererEvent,
        envelope: { sessionKey: string; event: StreamEvent },
      ) => listener(envelope.sessionKey, envelope.event);
      ipcRenderer.on("chat:event", handler);
      return () => ipcRenderer.removeListener("chat:event", handler);
    },
  },
  // 阶段 5 T-c07＋M-4 收口：本地知识库域（内核 /v1/kb 面，§8.13；b64 载体过 IPC）
  kb: {
    list: () => ipcRenderer.invoke("kb:list"),
    create: (payload: { name: string; embedding_model: string; dimensions: number }) =>
      ipcRenderer.invoke("kb:create", payload),
    docs: (kbId: string) => ipcRenderer.invoke("kb:docs", kbId),
    disclosure: (kbId: string, files: { filename: string }[]) =>
      ipcRenderer.invoke("kb:disclosure", kbId, files),
    importDocs: (
      kbId: string,
      files: { filename: string; content: string }[],
      confirmed: boolean,
    ) => ipcRenderer.invoke("kb:importDocs", kbId, files, confirmed),
    remove: (kbId: string, confirm: boolean) => ipcRenderer.invoke("kb:remove", kbId, confirm),
    rebuild: (kbId: string, confirm: boolean) => ipcRenderer.invoke("kb:rebuild", kbId, confirm),
  },
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);

// 人机验证受控桥（T12；§3.6）：仅验证回传/取消——窗口与桥均不承载账号操作/凭据
contextBridge.exposeInMainWorld("uworkHumanVerification", {
  submit: (token: string) => ipcRenderer.send("auth:humanVerificationSubmit", token),
  cancel: () => ipcRenderer.send("auth:humanVerificationCancel"),
});
