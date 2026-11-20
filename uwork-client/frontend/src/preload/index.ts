import { contextBridge, ipcRenderer } from "electron";

const api = {
  auth: {
    getAuthConfig: () => ipcRenderer.invoke("auth:getAuthConfig"),
    requestCode: (email: string) => ipcRenderer.invoke("auth:requestCode", email),
    register: (payload: { email: string; code: string; password: string }) =>
      ipcRenderer.invoke("auth:register", payload),
    login: (payload: { email: string; password: string }) =>
      ipcRenderer.invoke("auth:login", payload),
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
