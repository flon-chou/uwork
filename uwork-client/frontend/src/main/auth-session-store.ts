/**
 * 主进程凭据持久化单点（T03；§3.2 底座整改计划）。
 *
 * refresh 经 Electron safeStorage（OS 保护密钥）加密后存 Electron userData 下
 * 专用 `auth-session.enc`；access 仅内存，不落盘。密文文件原子替换（先写临时
 * 文件再 rename）。加密不可用或 Linux `basic_text` 后端时不持久化、不降为明文
 * （§3.2 明确：这是 OS 保护密钥下的密文文件，不是凭证本体写入钥匙串）。
 * 渲染层不可得凭据——本模块仅主进程内使用，IPC 面只暴露账号展示信息与就绪状态。
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";

const SESSION_FILE = "auth-session.enc";

export interface PersistedSession {
  account_id: string;
  email: string;
  display_name?: string;
  refresh_token: string;
}

function sessionFilePath(): string {
  return path.join(app.getPath("userData"), SESSION_FILE);
}

async function encryptionUsable(): Promise<boolean> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
  // Linux basic_text 后端＝OS 保护密钥不可用：不落盘、不降明文（§3.2）。
  // 后端枚举为可选 API（版本差异）：存在才探测，缺省视为可用。
  const backendFn = (
    safeStorage as unknown as { getSelectedStorageBackend?: () => string }
  ).getSelectedStorageBackend;
  if (typeof backendFn !== "function") return true;
  try {
    return backendFn.call(safeStorage) !== "basic_text";
  } catch {
    return true;
  }
}

// 写入提交边界：生命周期切换/新的保存会同步推进 epoch 与序号，迟到写不得覆盖新凭据。
let writeEpoch = 0;
let latestWriteId = 0;
let commitChain: Promise<void> = Promise.resolve();

function invalidateWrites(): void {
  writeEpoch += 1;
  latestWriteId += 1;
}

export function invalidateSessionWrites(): void {
  invalidateWrites();
}

function serializeCommit<T>(task: () => Promise<T>): Promise<T> {
  const run = commitChain.then(task, task);
  commitChain = run.then(() => undefined, () => undefined);
  return run;
}

export async function saveSession(session: PersistedSession): Promise<boolean> {
  const epoch = writeEpoch;
  const writeId = ++latestWriteId;
  const valid = (): boolean => epoch === writeEpoch && writeId === latestWriteId;
  if (!(await encryptionUsable())) {
    // 无法写入新密文时旧文件（尤其切号前的其他账号）必须按写代际退役；
    // 留盘会在下次恢复/冷启动复活旧账号，退役失败显式抛错不伪装仅内存保存成功。
    await serializeCommit(async () => {
      if (!valid()) return;
      await fs.rm(sessionFilePath(), { force: true });
    });
    return false;
  }
  const cipher = await safeStorage.encryptStringAsync(JSON.stringify(session));
  if (!valid()) return false;
  const target = sessionFilePath();
  const tmp = `${target}.${writeId}.tmp`;
  try {
    await fs.writeFile(tmp, cipher);
    if (!valid()) {
      await fs.rm(tmp, { force: true });
      return false;
    }
    return await serializeCommit(async () => {
      if (!valid()) {
        await fs.rm(tmp, { force: true });
        return false;
      }
      await fs.rename(tmp, target); // 原子替换：半文件不复用（§3.6 形态）
      if (!valid()) {
        await fs.rm(target, { force: true });
        return false;
      }
      return true;
    });
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function loadSession(): Promise<PersistedSession | null> {
  if (!(await encryptionUsable())) return null;
  try {
    const cipher = await fs.readFile(sessionFilePath());
    const { result: plain } = await safeStorage.decryptStringAsync(cipher);
    const parsed = JSON.parse(plain) as PersistedSession;
    if (
      typeof parsed.account_id === "string" &&
      typeof parsed.refresh_token === "string"
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null; // 文件缺失/损坏＝无持久会话，重启需重新登录（明确语义，不降明文）
  }
}

export async function clearSession(): Promise<void> {
  invalidateWrites();
  await serializeCommit(async () => {
    await fs.rm(sessionFilePath(), { force: true });
  });
}
