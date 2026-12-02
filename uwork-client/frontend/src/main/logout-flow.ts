/**
 * 退出登录编排：本地凭据失效优先，远端撤销有界等待，运行时重启不阻塞返回。
 * 纯逻辑零 electron 导入，便于对「清理顺序／超时／异常」做确定性测试。
 */

export interface LogoutSession {
  account_id: string;
  refresh_token: string;
}

/** 远端撤销等待预算：超过即先回渲染层，后台继续尝试，避免退出明显卡顿。 */
export const REMOTE_REVOCATION_BUDGET_MS = 800;

export interface LogoutFlowDeps {
  loadSession: () => Promise<LogoutSession | null>;
  currentAccountId: () => string | null;
  accessTokenFor: (accountId: string) => string | null;
  clearPersistedSession: () => Promise<void>;
  /** 清内存登录态、网关令牌文件与续期代际；不得抛出阻塞退出。 */
  clearLocalState: (accountId: string | null) => void;
  /** 只发起重启，不等待内核冷启动完成。 */
  restartRuntime: () => void;
  refreshAccessToken: (refreshToken: string) => Promise<string | null>;
  revokeRemote: (accessToken: string) => Promise<boolean>;
  remoteBudgetMs?: number;
}

export interface LogoutResult {
  logged_out: boolean;
  remote_confirmed: boolean;
}

function settleWithin<T>(task: Promise<T>, budgetMs: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), budgetMs);
    task.then(finish, () => finish(fallback));
  });
}

export async function performLogout(deps: LogoutFlowDeps): Promise<LogoutResult> {
  const persisted = await deps.loadSession();
  const accountId = persisted?.account_id ?? deps.currentAccountId();
  const accessToken = accountId === null ? null : deps.accessTokenFor(accountId);

  // 持久会话删除失败时保持内存态与 UI 会话，向调用方抛错供用户重试；
  // 不能出现「界面已退出、磁盘仍可自动恢复」的假登出。
  await deps.clearPersistedSession();
  deps.clearLocalState(accountId);
  deps.restartRuntime();

  if (persisted === null && accessToken === null) {
    return { logged_out: true, remote_confirmed: false };
  }

  const remoteTask = (async () => {
    const token = accessToken ?? (persisted === null
      ? null
      : await deps.refreshAccessToken(persisted.refresh_token));
    return token === null ? false : deps.revokeRemote(token);
  })().catch(() => false);

  const remoteConfirmed = await settleWithin(
    remoteTask,
    deps.remoteBudgetMs ?? REMOTE_REVOCATION_BUDGET_MS,
    false,
  );
  return { logged_out: true, remote_confirmed: remoteConfirmed };
}
