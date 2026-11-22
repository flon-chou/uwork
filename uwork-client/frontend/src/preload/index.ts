import { contextBridge, ipcRenderer } from "electron";

// 冷启动补投缓冲（整改 T13）：preload 先于页面脚本执行——渲染层挂载前派发的 token
// 缓存于此，invite.onToken 首次订阅即补发（与主进程缓冲配合关闭挂载竞态）。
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
    createOrder: (body: { plan_version_id: string; channel?: string; seats?: number }) =>
      ipcRenderer.invoke("billing:createOrder", body),
    getOrder: (orderId: string) => ipcRenderer.invoke("billing:getOrder", orderId),
    // T-d02：个人订阅卡（读/自动续费开关/退订）
    subscription: () => ipcRenderer.invoke("billing:subscription"),
    setAutoRenew: (enabled: boolean) => ipcRenderer.invoke("billing:setAutoRenew", enabled),
    cancelSubscription: () => ipcRenderer.invoke("billing:cancelSubscription"),
    // T-d04：消费明细分页
    ledger: (page?: number, size?: number) => ipcRenderer.invoke("billing:ledger", page, size),
  },
  // 阶段 5 T-d07：设备级设置（settings.device.json；外观三选一读写）
  settings: {
    getAppearance: () => ipcRenderer.invoke("settings:getAppearance"),
    setAppearance: (mode: string) => ipcRenderer.invoke("settings:setAppearance", mode),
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
  // 阶段 5 T-d09：旧根迁移引导位（只读检测；向导页由泳道 b 挂接）
  migration: {
    hint: () => ipcRenderer.invoke("migration:hint"),
  },
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);

// 人机验证受控桥（T12；§3.6）：仅验证回传/取消——窗口与桥均不承载账号操作/凭据
contextBridge.exposeInMainWorld("uworkHumanVerification", {
  submit: (token: string) => ipcRenderer.send("auth:humanVerificationSubmit", token),
  cancel: () => ipcRenderer.send("auth:humanVerificationCancel"),
});
