import { contextBridge, ipcRenderer } from "electron";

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
      const handler = (_e: Electron.IpcRendererEvent, token: string) => listener(token);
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
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);

// 人机验证受控桥（T12；§3.6）：仅验证回传/取消——窗口与桥均不承载账号操作/凭据
contextBridge.exposeInMainWorld("uworkHumanVerification", {
  submit: (token: string) => ipcRenderer.send("auth:humanVerificationSubmit", token),
  cancel: () => ipcRenderer.send("auth:humanVerificationCancel"),
});
