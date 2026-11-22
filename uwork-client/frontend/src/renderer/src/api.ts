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
  // T-b03 能力市场消费面（preload 白名单 IPC 类型）
  capabilities: {
    market: (kind: string) => Promise<AuthCallResult>;
    installed: () => Promise<AuthCallResult>;
    install: (item: {capability_id: string; version: string; archive_sha256?: string | null}) =>
      Promise<AuthCallResult>;
    uninstall: (capabilityId: string) => Promise<AuthCallResult>;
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
  // T-b09 旧能力迁移向导（preload 白名单 IPC 类型）
  migration: {
    scan: () => Promise<AuthCallResult>;
    import: (ids: string[]) => Promise<AuthCallResult>;
  };
  org: {
    me: () => Promise<AuthCallResult>;
    detail: (orgId: string) => Promise<AuthCallResult>;
    spaces: (orgId: string, since?: string) => Promise<AuthCallResult>;
    createSpace: (orgId: string, name: string) => Promise<AuthCallResult>;
    leave: (orgId: string) => Promise<AuthCallResult>;
  };
}

declare global {
  interface Window {
    uwork: UworkBridge;
  }
}

export const authApi = (): UworkBridge["auth"] => window.uwork.auth;

export function detailOf(result: AuthCallResult): string {
  const detail = result.body.detail;
  return typeof detail === "string" && detail ? detail : "请求失败，请稍后重试";
}
