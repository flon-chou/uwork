/**
 * 自动任务 IPC 面（内核 /v1/automation；票据通道，形制沿 kb.ts）。
 * 只转发任务定义、全局执行记录、补跑与内置模板四类请求；渲染层零 electron 导入（GUARDRAIL-14）。
 * 另承载定时任务页「保持本机唤醒」设备开关（§11.18.1）：主进程 powerSaveBlocker 唯一持有者。
 */

import { ipcMain, powerSaveBlocker } from "electron";
import { activeAccountId, supervisor } from "./auth";
import { dataRoot } from "./paths";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";

interface IpcResult {
  status: number;
  body: Record<string, unknown>;
}

const INVALID = { status: 422, body: { detail: "请求参数不合法" } };

/** 内核本地 /v1/automation 调用（票据通道；登录门沿 kb.ts 形制）。 */
async function kernelAutomationJson(
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<IpcResult> {
  const accountId = activeAccountId();
  if (accountId === null) return { status: 401, body: { detail: "未登录" } };
  const method =
    init?.body === undefined ? (init?.method ?? "GET") : (init?.method ?? "POST");
  let response: Response;
  try {
    response = await supervisor.request(path, {
      method,
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    return { status: 503, body: { detail: "内核未启动或不可达" } };
  }
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { detail: text };
    }
  }
  return { status: response.status, body: parsed };
}

function recordOf(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

function taskIdOf(payload: Record<string, unknown> | null): string {
  const value = payload?.task_id;
  return typeof value === "string" ? value.trim() : "";
}

/** 内核请求体拒绝多余字段（extra=forbid），主进程按端点契约白名单转发。 */
function pick(
  payload: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (payload[key] !== undefined) body[key] = payload[key];
  }
  return body;
}

const CREATE_KEYS = [
  "name",
  "prompt",
  "schedule",
  "space_id",
  "enabled",
  "source",
  "model_id",
  "expires_at",
  "output_mode",
  "unattended",
] as const;
const UPDATE_KEYS = [
  "name",
  "prompt",
  "schedule",
  "space_id",
  "enabled",
  "model_id",
  "expires_at",
  "output_mode",
  "unattended",
] as const;
const RERUN_KEYS = ["occurrence_id", "idempotency_id"] as const;

let keepAwakeBlocker: number | null = null;

/** 保持本机唤醒（设备设置，默认开）：开启时持 powerSaveBlocker 阻止自动休眠。 */
function readKeepAwake(): boolean {
  return loadDeviceSettings(dataRoot()).settings.automation?.keep_awake !== false;
}

function applyKeepAwake(enabled: boolean): void {
  if (enabled) {
    if (keepAwakeBlocker === null || !powerSaveBlocker.isStarted(keepAwakeBlocker)) {
      keepAwakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
    }
    return;
  }
  if (keepAwakeBlocker !== null) {
    if (powerSaveBlocker.isStarted(keepAwakeBlocker)) powerSaveBlocker.stop(keepAwakeBlocker);
    keepAwakeBlocker = null;
  }
}

export function registerAutomationIpc(): void {
  // 启动即按已保存的开关恢复唤醒阻塞（默认开）
  applyKeepAwake(readKeepAwake());

  // 任务清单（GET /v1/automation/tasks；include_deleted=true 只返回已删除任务）
  ipcMain.handle("automation:list", (_e, includeDeleted: unknown) =>
    kernelAutomationJson(
      `/v1/automation/tasks?include_deleted=${includeDeleted === true ? "true" : "false"}`,
    ),
  );

  // 创建（POST /v1/automation/tasks；来源标注随体，仅作审计来源）
  ipcMain.handle("automation:create", (_e, payload: unknown) => {
    const record = recordOf(payload);
    if (record === null) return Promise.resolve(INVALID);
    return kernelAutomationJson("/v1/automation/tasks", {
      method: "POST",
      body: pick(record, CREATE_KEYS),
    });
  });

  // 编辑/启停（PATCH /v1/automation/tasks/{id}；至少一项变更由内核裁决）
  ipcMain.handle("automation:update", (_e, payload: unknown) => {
    const record = recordOf(payload);
    const taskId = taskIdOf(record);
    if (record === null || taskId === "") return Promise.resolve(INVALID);
    return kernelAutomationJson(`/v1/automation/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: pick(record, UPDATE_KEYS),
    });
  });

  // 删除（DELETE /v1/automation/tasks/{id}；墓碑化，历史执行记录与会话保留）
  ipcMain.handle("automation:remove", (_e, taskId: unknown) => {
    const id = typeof taskId === "string" ? taskId.trim() : "";
    if (id === "") return Promise.resolve(INVALID);
    return kernelAutomationJson(`/v1/automation/tasks/${encodeURIComponent(id)}`, {
      method: "DELETE",
      body: { confirm: true },
    });
  });

  // 执行记录（GET /v1/automation/occurrences；全局倒序，游标分页＋任务/状态筛选）
  ipcMain.handle("automation:occurrences", (_e, payload: unknown) => {
    const record = recordOf(payload);
    if (record === null) return Promise.resolve(INVALID);
    const params = new URLSearchParams();
    const limit = typeof record.limit === "number" ? Math.trunc(record.limit) : 50;
    params.set("limit", String(limit));
    if (typeof record.before === "string" && record.before !== "") {
      params.set("before", record.before);
    }
    if (typeof record.task_id === "string" && record.task_id.trim() !== "") {
      params.set("task_id", record.task_id.trim());
    }
    if (typeof record.status === "string" && record.status.trim() !== "") {
      params.set("status", record.status.trim());
    }
    return kernelAutomationJson(`/v1/automation/occurrences?${params.toString()}`);
  });

  // 手动补跑（POST /v1/automation/tasks/{id}/rerun；同一意图标识重复请求返回既有记录）
  ipcMain.handle("automation:rerun", (_e, payload: unknown) => {
    const record = recordOf(payload);
    const taskId = taskIdOf(record);
    if (record === null || taskId === "") return Promise.resolve(INVALID);
    return kernelAutomationJson(`/v1/automation/tasks/${encodeURIComponent(taskId)}/rerun`, {
      method: "POST",
      body: pick(record, RERUN_KEYS),
    });
  });

  // 内置模板目录（GET /v1/automation/templates；本机只读，不联网）
  ipcMain.handle("automation:templates", () => kernelAutomationJson("/v1/automation/templates"));

  // 保持本机唤醒（设备设置；主进程 powerSaveBlocker 唯一持有者）
  ipcMain.handle("automation:getKeepAwake", () => ({
    status: 200,
    body: { keep_awake: readKeepAwake() },
  }));
  ipcMain.handle("automation:setKeepAwake", (_e, enabled: unknown) => {
    if (typeof enabled !== "boolean") return INVALID;
    saveDeviceSettings(dataRoot(), { automation: { keep_awake: enabled } });
    applyKeepAwake(enabled);
    return { status: 200, body: { keep_awake: enabled } };
  });
}
