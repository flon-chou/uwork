/**
 * 本地数据清除操作记录（US-CLI-52；§11.18.6）。
 *
 * 独立小模块：认证域（自动恢复阻断）与清理域（删除流程）共用同一记录读写，
 * 避免两者互相导入形成环。记录只含操作 ID、账号键、固定范围与阶段，
 * 不是设置偏好、备份、兼容标记或自动补偿队列。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { localDataClearFile } from "./paths";

export interface ClearOperation {
  operation_id: string;
  account_id: string;
  categories: string[];
  phase: string;
  status: "running" | "stopped" | "done";
  updated_at: string;
}

/** 读取当前清除操作记录；损坏或不存在返回 null（损坏由调用方给出指引）。 */
export function readClearOperation(): ClearOperation | null {
  const file = localDataClearFile();
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof parsed.operation_id !== "string" || typeof parsed.account_id !== "string") return null;
    return {
      operation_id: parsed.operation_id,
      account_id: parsed.account_id,
      categories: Array.isArray(parsed.categories)
        ? parsed.categories.filter((item): item is string => typeof item === "string")
        : [],
      phase: typeof parsed.phase === "string" ? parsed.phase : "unknown",
      status: parsed.status === "running" || parsed.status === "stopped" || parsed.status === "done"
        ? parsed.status
        : "running",
      updated_at: typeof parsed.updated_at === "string" ? parsed.updated_at : "",
    };
  } catch {
    return null;
  }
}

/** 该账号是否有未完成的清除操作（阻断自动恢复）。 */
export function readPendingClearFor(accountId: string): ClearOperation | null {
  const operation = readClearOperation();
  if (operation === null) return null;
  if (operation.account_id !== accountId) return null;
  if (operation.status === "done") return null;
  return operation;
}

/** 原子写操作记录。 */
export function writeClearOperation(operation: ClearOperation): void {
  const file = localDataClearFile();
  const temp = `${file}.tmp-${process.pid}`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(temp, `${JSON.stringify(operation, null, 2)}\n`, "utf8");
  renameSync(temp, file);
}

/** 删除操作记录（全部范围处理成功后；直接删除，不留 .done 残留）。 */
export function removeClearOperation(): void {
  const file = localDataClearFile();
  rmSync(file, { force: true });
  rmSync(`${file}.done`, { force: true });
}
