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
  // 阶段 5 T-a02：工作空间域（preload 白名单 IPC 类型；§8.13 内核本地端点）
  workspace: {
    list: () => Promise<AuthCallResult>;
    create: (name: string) => Promise<AuthCallResult>;
    rename: (spaceId: string, name: string) => Promise<AuthCallResult>;
    convertDefault: (spaceId: string) => Promise<AuthCallResult>;
    archive: (spaceId: string) => Promise<AuthCallResult>;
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
  // 阶段 5 T-a07：会话工作台（SSE 通道＋发送＋打断；§8.13 interrupt 行）
  chat: {
    open: (sessionId: string, agentId: string) => Promise<{ ok: boolean }>;
    close: (sessionId: string) => Promise<{ ok: boolean }>;
    send: (
      sessionId: string,
      agentId: string,
      text: string,
    ) => Promise<AuthCallResult>;
    interrupt: (sessionId: string, agentId: string) => Promise<AuthCallResult>;
    onEvent: (
      listener: (sessionId: string, event: Record<string, unknown>) => void,
    ) => () => void;
  };
}

declare global {
  interface Window {
    uwork: UworkBridge;
  }
}

export const authApi = (): UworkBridge["auth"] => window.uwork.auth;

/** 工作空间行（内核 GET /v1/spaces 投影；kind 供左侧两组分组，§8.6）。 */
export interface SpaceRowView {
  id: string;
  name: string;
  kind: "normal" | "default";
  status: string;
  default_session_id: string | null;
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

export function detailOf(result: AuthCallResult): string {
  const detail = result.body.detail;
  return typeof detail === "string" && detail ? detail : "请求失败，请稍后重试";
}
