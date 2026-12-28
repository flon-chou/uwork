/**
 * 连接器凭证 IPC（C2；§3.10 D12／US-CLI-36/41）：渲染层只见键名/用途/三态与更新时间。
 *
 * - 存储：主进程 safeStorage（`connector-secrets-store.ts`，account+device+key_ref 隔离）；
 * - 推送：变更即全量推送内核内存（PUT /v1/connector-secrets）；内核就绪时补推（onReady 链）；
 * - 零回显：任何响应/日志不含凭证值；录入/轮换/撤销只回状态与更新时间。
 */

import { app, ipcMain, safeStorage } from "electron";
import { activeAccountId, kernelTicketJson, supervisor } from "./auth";
import { registeredDeviceId } from "./device";
import { refreshManagedBinForAccount } from "./managed-bin";
import {
  type ConnectorDeclaration,
  type ConnectorSecretEntries,
  type ConnectorSecretsRead,
  mergeSecretStatus,
  readConnectorSecrets,
  writeConnectorSecrets,
} from "./connector-secrets-store";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

/** 凭证值技术安全界（设计未给数值；单值 8KB 上限，防异常载荷）。 */
const MAX_SECRET_BYTES = 8 * 1024;

const encrypt = (value: string) => safeStorage.encryptStringAsync(value);
const decrypt = async (value: Buffer) => (await safeStorage.decryptStringAsync(value)).result;

/** 已登记设备号严格读取：未登记显式失败，禁止以账号 ID 冒充（§7.14）。 */
function readDeviceId(accountId: string): string {
  const deviceId = registeredDeviceId(accountId);
  if (deviceId === null) {
    throw new Error("设备身份未登记：请重新登录完成设备登记后再读写连接器凭证");
  }
  return deviceId;
}

/** B1：内核锚——载荷账号必须等于内核运行时账号（禁空账号回退；onReady 补推不以
 * active 落定为前提，登录窗口内内核运行时已是该账号即可安全推送本账号凭证）。 */
function kernelAnchored(accountId: string): boolean {
  return supervisor.account === accountId;
}

/** B1：完整锚——内核运行时与当前登录账号均为载荷账号（IPC 变更面）。 */
function accountAnchored(accountId: string): boolean {
  return activeAccountId() === accountId && kernelAnchored(accountId);
}

/** B4：按账号串行化「读→改写→推送→清标记」，防 pending 竞态回写旧条目。 */
const accountQueues = new Map<string, Promise<unknown>>();

function withAccountLock<T>(accountId: string, task: () => Promise<T>): Promise<T> {
  const previous = accountQueues.get(accountId) ?? Promise.resolve();
  const run = previous.then(task, task);
  accountQueues.set(accountId, run.then(() => undefined, () => undefined));
  return run;
}

/** M3：pending 补推有界退避（5s/15s/60s/300s，最多 4 次；就绪或序号变化即停止）。 */
const PENDING_RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000];
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelPendingRetry(accountId: string): void {
  const timer = pendingTimers.get(accountId);
  if (timer !== undefined) clearTimeout(timer);
  pendingTimers.delete(accountId);
}

function schedulePendingRetry(accountId: string, attempt = 0): void {
  cancelPendingRetry(accountId);
  if (attempt >= PENDING_RETRY_DELAYS_MS.length) return;
  const timer = setTimeout(() => {
    pendingTimers.delete(accountId);
    void withAccountLock(accountId, async () => {
      // M1：补推锚在内核运行时账号（登录落定前也可重试；切号后内核已是他账号即放弃）
      if (!kernelAnchored(accountId)) return;
      const read = await load(accountId);
      if (!read.pendingPush) return;
      const pushed = await pushSecrets(accountId, { requireActive: false })
        .catch(() => false);
      if (!pushed) schedulePendingRetry(accountId, attempt + 1);
    }).catch(() => undefined);  // 设备身份缺失等读取失败：不产生未处理拒绝，按待补推保留
  }, PENDING_RETRY_DELAYS_MS[attempt]);
  timer.unref?.();
  pendingTimers.set(accountId, timer);
}

async function load(accountId: string): Promise<ConnectorSecretsRead> {
  return readConnectorSecrets(
    app.getPath("userData"), accountId, readDeviceId(accountId), decrypt);
}

/** M6：推送失败持久化待补推标记（幂等；下次就绪/变更自动重试）。 */
async function markPushPending(accountId: string, entries: ConnectorSecretEntries): Promise<void> {
  await writeConnectorSecrets(
    app.getPath("userData"), accountId, readDeviceId(accountId), entries, encrypt,
    { pendingPush: true });
}

async function declarations(accountId: string): Promise<ConnectorDeclaration[] | null> {
  // B1：载荷账号＝当前账号；切号窗口内核已是他账号时拒签（409→按不可用返回）
  const result = await kernelTicketJson("/v1/connector-secrets", undefined, {}, accountId);
  if (result.status !== 200) {
    return null;
  }
  return (result.body.connectors ?? []) as ConnectorDeclaration[];
}

async function pushSecrets(
  accountId: string,
  options: { requireActive?: boolean } = {},
): Promise<boolean> {
  // B1：切号代际——载荷账号与内核账号不一致即放弃（不向他账号内核推本账号凭证）；
  // M1：onReady/补推路径仅以内核运行时账号为锚（登录尚未落定也可推送本账号凭证）
  const anchored = (): boolean => options.requireActive === false
    ? kernelAnchored(accountId)
    : accountAnchored(accountId);
  if (!anchored()) return false;
  const read = await load(accountId);
  // M7：不可读/设备不一致一律禁推送（不把不可信密文同步进内核内存）
  if (read.unreadable || read.deviceMismatch) return false;
  if (!anchored()) return false;
  const secrets: Record<string, string> = {};
  for (const [keyRef, entry] of Object.entries(read.entries)) {
    secrets[keyRef] = entry.value;
  }
  // 票据通道以 body 存在判定 POST；内核推送端点 PUT/POST 同义
  const result = await kernelTicketJson("/v1/connector-secrets", { secrets }, {}, accountId);
  if (!anchored()) return false;  // 发送后切号：结果不作数、不清标记
  // CLI 凭证新管道：复用同一密文读面，内核只接受已声明 CLI key_ref
  const cliResult = await kernelTicketJson("/v1/cli-secrets", { secrets }, {}, accountId);
  if (!anchored()) return false;
  const ok = result.status === 200 && cliResult.status === 200;
  if (ok) {
    cancelPendingRetry(accountId);
    if (read.pendingPush) {
      // B4：清标记只更新标记——按新读条目回写，绝不回写推送前的旧 entries
      const fresh = await load(accountId);
      if (!fresh.unreadable && !fresh.deviceMismatch && anchored()) {
        await writeConnectorSecrets(
          app.getPath("userData"), accountId, readDeviceId(accountId), fresh.entries, encrypt,
          { pendingPush: false });
      }
    }
  }
  return ok;
}

async function pushAllSecrets(accountId: string | null): Promise<void> {
  if (accountId === null) return;
  await withAccountLock(accountId, async () => {
    try {
      const pushed = await pushSecrets(accountId, { requireActive: false });
      if (!pushed && kernelAnchored(accountId)) {
        const read = await load(accountId);
        if (read.unreadable || read.deviceMismatch) return;
        // M3：内核刷新失败（502）等真实失败——保留/补写待补推标记后退避重试；
        // 无待推内容（空表且无标记）不空转
        if (!read.pendingPush && Object.keys(read.entries).length === 0) return;
        if (!read.pendingPush) {
          await markPushPending(accountId, read.entries).catch(() => undefined);
        }
        schedulePendingRetry(accountId);
      }
    } catch {
      // 内核未就绪：保留 pending，退避重试；不静默丢失（本地密文仍在）
      if (kernelAnchored(accountId)) schedulePendingRetry(accountId);
    }
  });
}

function errorBody(status: number, code: string, detail: string): IpcResult {
  return { status, body: { code, detail } };
}

export function registerCapabilitiesSecretsIpc(): void {
  // 内核就绪补推（与自定义模型密钥的 onReady 链式共存）
  const previous = supervisor.onReady;
  supervisor.onReady = async (accountId: string | null) => {
    await previous?.(accountId);
    // M1：就绪回调按内核运行时账号放行——迟到的回调（运行时已被切走）不得把旧账号
    // 凭证推给新运行时；登录落定前（active 尚未置位）内核已是该账号即补推本账号凭证。
    if (accountId === null || !kernelAnchored(accountId)) return;
    await pushAllSecrets(accountId);
    await refreshManagedBinForAccount(accountId);
  };

  // 授权三态清单（声明来自内核 connector.json；状态来自本地安全存储）
  ipcMain.handle(
    "capabilities:secrets:list",
    async (_e, capabilityId?: string | null): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return errorBody(401, "AUTH_REQUIRED", "未登录");
      const rows = await declarations(accountId);
      if (rows === null) {
        return errorBody(503, "KERNEL_UNAVAILABLE", "内核连接器声明面不可用，请稍后重试");
      }
      const filtered = capabilityId
        ? rows.filter(row => row.capability_id === capabilityId)
        : rows;
      const read = await load(accountId);
      return {
        status: 200,
        body: {
          connectors: mergeSecretStatus(filtered, read),
          // M6：本机已变更、内核待同步（UI 区分「本机已撤销/内核待同步」）
          kernel_sync_pending: read.pendingPush,
          // M7：密文与当前设备绑定不一致（授权三态全部按 invalid 呈现）
          device_mismatch: read.deviceMismatch,
        },
      };
    },
  );

  // 录入/轮换（同 key_ref 覆盖）：只回状态与更新时间，永不回显值
  ipcMain.handle(
    "capabilities:secrets:set",
    async (
      _e,
      input: { capability_id: string; key_ref: string; value: string },
    ): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return errorBody(401, "AUTH_REQUIRED", "未登录");
      const value = typeof input?.value === "string" ? input.value : "";
      if (value === "") return errorBody(400, "CONNECTOR_SECRET_INVALID", "凭证值不能为空");
      if (Buffer.byteLength(value, "utf8") > MAX_SECRET_BYTES) {
        return errorBody(400, "CONNECTOR_SECRET_INVALID", "凭证值超过上限（8KB）");
      }
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        return errorBody(
          500, "SECURE_STORAGE_UNAVAILABLE", "系统安全存储不可用，拒绝以明文保存（§1.4）");
      }
      return withAccountLock(accountId, async (): Promise<IpcResult> => {
        const rows = await declarations(accountId);
        if (rows === null) {
          return errorBody(503, "KERNEL_UNAVAILABLE", "内核连接器声明面不可用，请稍后重试");
        }
        const declared = rows
          .find(row => row.capability_id === input.capability_id)
          ?.keys.some(key => key.key_ref === input.key_ref) ?? false;
        if (!declared) {
          return errorBody(
            404, "CONNECTOR_KEY_UNDECLARED", "该键未在连接器清单声明（请先安装/更新连接器）");
        }
        const read = await load(accountId);
        const entries: ConnectorSecretEntries = { ...read.entries };
        const updatedAt = new Date().toISOString();
        entries[input.key_ref] = { value, updated_at: updatedAt };
        await writeConnectorSecrets(app.getPath("userData"), accountId,
          readDeviceId(accountId), entries, encrypt);
        const pushed = await pushSecrets(accountId).catch(() => false);
        if (!pushed) {
          await markPushPending(accountId, entries).catch(() => undefined);
          schedulePendingRetry(accountId);  // M3：失败即排有界退避补推
        }
        await refreshManagedBinForAccount(accountId);
        return {
          status: 200,
          body: {
            capability_id: input.capability_id,
            key_ref: input.key_ref,
            status: "configured",
            updated_at: updatedAt,
            pushed,
          },
        };
      });
    },
  );

  // 撤销：删除本地密文条目并推送内核；回到待授权（missing）
  ipcMain.handle(
    "capabilities:secrets:revoke",
    async (
      _e,
      input: { capability_id: string; key_ref: string },
    ): Promise<IpcResult> => {
      const accountId = activeAccountId();
      if (accountId === null) return errorBody(401, "AUTH_REQUIRED", "未登录");
      return withAccountLock(accountId, async (): Promise<IpcResult> => {
        const read = await load(accountId);
        if (read.unreadable) {
          return errorBody(
            500, "SECURE_STORAGE_UNREADABLE", "凭证存储不可读；请重新授权覆盖（§3.10）");
        }
        if (read.deviceMismatch) {
          // M7：密文绑定他设备——不按本机撤销处理，须重新授权覆盖
          return errorBody(
            409, "SECURE_STORAGE_DEVICE_MISMATCH",
            "凭证存储与当前设备不一致；请重新授权覆盖（§3.10）");
        }
        const entries: ConnectorSecretEntries = { ...read.entries };
        delete entries[input.key_ref];
        await writeConnectorSecrets(app.getPath("userData"), accountId,
          readDeviceId(accountId), entries, encrypt);
        const pushed = await pushSecrets(accountId).catch(() => false);
        if (!pushed) {
          await markPushPending(accountId, entries).catch(() => undefined);
          schedulePendingRetry(accountId);  // M3：失败即排有界退避补推
        }
        await refreshManagedBinForAccount(accountId);
        return {
          status: 200,
          body: {
            capability_id: input.capability_id,
            key_ref: input.key_ref,
            status: "missing",
            updated_at: null,
            pushed,
          },
        };
      });
    },
  );
}