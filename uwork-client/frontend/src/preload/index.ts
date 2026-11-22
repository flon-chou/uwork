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
  // T-b03 能力市场消费面（白名单 IPC；安装编排经主进程，无凭据出入渲染层）
  capabilities: {
    market: (kind: string) => ipcRenderer.invoke("capabilities:market", kind),
    installed: () => ipcRenderer.invoke("capabilities:installed"),
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      ipcRenderer.invoke("capabilities:install", item),
    uninstall: (capabilityId: string) =>
      ipcRenderer.invoke("capabilities:uninstall", capabilityId),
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
  // T-b09 旧能力迁移向导（白名单 IPC；旧根只读在内核强制）
  migration: {
    scan: () => ipcRenderer.invoke("migration:scan"),
    import: (ids: string[]) => ipcRenderer.invoke("migration:import", ids),
  },
  org: {
    me: () => ipcRenderer.invoke("org:me"),
    detail: (orgId: string) => ipcRenderer.invoke("org:detail", orgId),
    spaces: (orgId: string, since?: string) => ipcRenderer.invoke("org:spaces", orgId, since),
    createSpace: (orgId: string, name: string) =>
      ipcRenderer.invoke("org:createSpace", orgId, name),
    leave: (orgId: string) => ipcRenderer.invoke("org:leave", orgId),
  },
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);

// 人机验证受控桥（T12；§3.6）：仅验证回传/取消——窗口与桥均不承载账号操作/凭据
contextBridge.exposeInMainWorld("uworkHumanVerification", {
  submit: (token: string) => ipcRenderer.send("auth:humanVerificationSubmit", token),
  cancel: () => ipcRenderer.send("auth:humanVerificationCancel"),
});
