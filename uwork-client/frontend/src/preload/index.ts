import { contextBridge, ipcRenderer } from "electron";

const api = {
  auth: {
    getAuthConfig: () => ipcRenderer.invoke("auth:getAuthConfig"),
    requestCode: (email: string) => ipcRenderer.invoke("auth:requestCode", email),
    register: (payload: { email: string; code: string; password: string }) =>
      ipcRenderer.invoke("auth:register", payload),
    login: (payload: { email: string; password: string }) =>
      ipcRenderer.invoke("auth:login", payload),
    // T03 命名操作：恢复/登出只返回账号展示信息与就绪/失败状态（§3.2 IPC 边界；
    // renderer 拿不到 access/refresh/私钥/票据密钥）
    restore: () => ipcRenderer.invoke("auth:restore"),
    logout: () => ipcRenderer.invoke("auth:logout"),
    reset: (email: string) => ipcRenderer.invoke("auth:reset", email),
    resetConfirm: (payload: { token: string; new_password: string }) =>
      ipcRenderer.invoke("auth:resetConfirm", payload),
  },
  app: {
    dataRoot: () => ipcRenderer.invoke("app:dataRoot"),
  },
};

export type UworkApi = typeof api;

contextBridge.exposeInMainWorld("uwork", api);
