/**
 * 会话已读位置按账号持久化（设计 §8.17.4/§11.17.9）：账号目录 session-read.json，
 * 只存 session_id → 最近已查看终态轮 reply_id（不透明位置，无正文）。
 * seed/mark/remove 共用同一按账号顺序的提交边界：每个任务在提交时基于当前内存构造新表，
 * 落盘成功才提交内存，杜绝预捕获旧快照覆盖较新记录；markRead 以实际落盘确认作为 ack。
 * 原子写（唯一临时文件＋rename）；账号作用域不符一律 no-op；登出只清内存；损坏按首次无文件处理并记警告。
 */

import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { sessionReadFile } from "./paths";
import { readPendingClearFor } from "./local-data-record";

export interface SessionReadSnapshotItem {
  session_id: string;
  unread_position: string | null;
}

interface ReadFileShape {
  version: 1;
  read_positions: Record<string, string>;
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "unknown";
}

function parseReadFile(raw: string): Map<string, string> | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  if (source.version !== 1) return null;
  const positions = source.read_positions;
  if (typeof positions !== "object" || positions === null || Array.isArray(positions)) return null;
  const map = new Map<string, string>();
  for (const [sessionId, replyId] of Object.entries(positions as Record<string, unknown>)) {
    if (sessionId === "" || typeof replyId !== "string" || replyId === "") return null;
    map.set(sessionId, replyId);
  }
  return map;
}

export class SessionReadStore {
  private accountId: string | null = null;
  private seedPending = false;
  private readPositions = new Map<string, string>();
  private writeSeq = 0;
  private commitChain: Promise<void> = Promise.resolve();

  /** 绑定当前账号：由账号所有权边界唯一调用；切账号重载磁盘位置，null 只清内存。 */
  bindAccount(accountId: string | null): void {
    if (accountId === this.accountId) return;
    this.accountId = accountId;
    this.seedPending = false;
    this.readPositions.clear();
    if (accountId === null) return;
    this.load(accountId);
  }

  /** 当前绑定账号已提交（已落盘）的已读位置快照；账号不匹配返回 null。 */
  positions(accountId: string): Record<string, string> | null {
    if (accountId !== this.accountId) return null;
    return Object.fromEntries(this.readPositions.entries());
  }

  /** 第一份快照到达：仅在首次无文件（或损坏）时以当前位置作已读种子并落盘。 */
  seedFromSnapshot(accountId: string, items: ReadonlyArray<SessionReadSnapshotItem>): void {
    if (this.accountId === null || accountId !== this.accountId || !this.seedPending) return;
    const seed: Array<[string, string]> = [];
    for (const item of items) {
      if (typeof item.session_id !== "string" || item.session_id === "") continue;
      if (typeof item.unread_position !== "string" || item.unread_position === "") continue;
      seed.push([item.session_id, item.unread_position]);
    }
    void this.enqueue(async () => {
      if (this.accountId !== accountId || !this.seedPending) return false;
      const next = new Map(this.readPositions);
      for (const [sessionId, replyId] of seed) {
        // 首帧前已有明确已读标记的会话保留标记，不被历史种子覆盖
        if (!next.has(sessionId)) next.set(sessionId, replyId);
      }
      const ok = await this.writeSnapshot(accountId, next);
      if (!ok) return false;
      this.readPositions = next;
      this.seedPending = false;
      return true;
    });
  }

  /** 标记已读并等待实际落盘确认：true＝本次写入已确认成功，false＝账号不匹配或落盘失败。 */
  markRead(accountId: string, sessionId: string, replyId: string): Promise<boolean> {
    if (this.accountId === null || accountId !== this.accountId) return Promise.resolve(false);
    if (sessionId === "" || replyId === "") return Promise.resolve(false);
    return this.enqueue(async () => {
      if (this.accountId !== accountId) return false;
      // 内存只保留已落盘状态：同值即已持久化，无需重复写
      if (this.readPositions.get(sessionId) === replyId) return true;
      const next = new Map(this.readPositions);
      next.set(sessionId, replyId);
      const ok = await this.writeSnapshot(accountId, next);
      if (!ok) return false;
      this.readPositions = next;
      return true;
    });
  }

  remove(accountId: string, sessionId: string): void {
    if (this.accountId === null || accountId !== this.accountId) return;
    void this.enqueue(async () => {
      if (this.accountId !== accountId) return false;
      if (!this.readPositions.has(sessionId)) return true;
      const next = new Map(this.readPositions);
      next.delete(sessionId);
      const ok = await this.writeSnapshot(accountId, next);
      if (!ok) return false;
      this.readPositions = next;
      return true;
    });
  }

  /** 等待已排队的提交任务全部完成（账号切换、读 IPC 与测试取证用）。 */
  flush(): Promise<void> {
    return this.commitChain;
  }

  private load(accountId: string): void {
    let file: string;
    try {
      file = sessionReadFile(accountId);
    } catch {
      console.warn("会话已读位置账号键非法，跳过读取");
      this.seedPending = true;
      return;
    }
    let raw: string;
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        console.warn("会话已读位置读取失败，按首次无文件处理", errorCode(error));
      }
      this.seedPending = true;
      return;
    }
    const parsed = parseReadFile(raw);
    if (parsed === null) {
      console.warn("会话已读位置文件损坏，按首次无文件处理");
      this.seedPending = true;
      return;
    }
    for (const [sessionId, replyId] of parsed) this.readPositions.set(sessionId, replyId);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.commitChain.then(task);
    this.commitChain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async writeSnapshot(accountId: string, positions: Map<string, string>): Promise<boolean> {
    // 待清除账号阻断迟到写入：清除记录已持久化时不再落盘，避免删后重建。
    if (readPendingClearFor(accountId) !== null) return false;
    let target: string;
    try {
      target = sessionReadFile(accountId);
    } catch {
      console.warn("会话已读位置账号键非法，跳过落盘");
      return false;
    }
    const shape: ReadFileShape = {
      version: 1,
      read_positions: Object.fromEntries(positions.entries()),
    };
    const payload = `${JSON.stringify(shape, null, 2)}\n`;
    const writeId = ++this.writeSeq;
    const tmp = `${target}.${writeId}.tmp`;
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(tmp, payload, "utf8");
      if (readPendingClearFor(accountId) !== null) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        return false;
      }
      await fs.rename(tmp, target);
      if (readPendingClearFor(accountId) !== null) {
        await fs.rm(target, { force: true }).catch(() => undefined);
        return false;
      }
      return true;
    } catch (error) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      console.warn("会话已读位置落盘失败", errorCode(error));
      return false;
    }
  }
}
