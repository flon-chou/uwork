/** 会话已读位置按账号持久化（§8.17.4）：原子写、写入 ack、账号隔离、损坏文件、首帧种子、会话移除裁剪。 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

import { SessionReadStore } from "../session-read-store";

const ACCOUNT_A = "aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbbbbbb";

let root: string;

function fileOf(account: string): string {
  return path.join(root, "accounts", account, "session-read.json");
}

function readFile(account: string): { version: number; read_positions: Record<string, string> } {
  return JSON.parse(readFileSync(fileOf(account), "utf8")) as {
    version: number;
    read_positions: Record<string, string>;
  };
}

function readFileSafe(account: string): { version: number; read_positions: Record<string, string> } | null {
  if (!existsSync(fileOf(account))) return null;
  return readFile(account);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "uwork-session-read-"));
  process.env.UWORK_DATA_ROOT = root;
});

afterEach(() => {
  delete process.env.UWORK_DATA_ROOT;
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("SessionReadStore 原子写与写入确认", () => {
  it("标记已读经唯一临时文件＋rename 原子落盘，写入完成后无临时文件残留", async () => {
    const rename = vi.spyOn(fsp, "rename");
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s0", unread_position: "reply-0" }]);
    await expect(store.markRead(ACCOUNT_A, "s1", "reply-1")).resolves.toBe(true);
    await expect(store.markRead(ACCOUNT_A, "s1", "reply-2")).resolves.toBe(true);
    await expect(store.markRead(ACCOUNT_A, "s2", "reply-3")).resolves.toBe(true);
    await store.flush();

    expect(rename).toHaveBeenCalledTimes(4);
    const tempNames = rename.mock.calls.map(([from]) => path.basename(String(from)));
    expect(new Set(tempNames).size).toBe(4);
    for (const name of tempNames) expect(name).toMatch(/^session-read\.json\.\d+\.tmp$/);
    for (const [, to] of rename.mock.calls) {
      expect(String(to)).toBe(fileOf(ACCOUNT_A));
    }
    const dir = path.join(root, "accounts", ACCOUNT_A);
    expect(readdirSync(dir)).toEqual(["session-read.json"]);
    expect(readFile(ACCOUNT_A)).toEqual({
      version: 1,
      read_positions: { s0: "reply-0", s1: "reply-2", s2: "reply-3" },
    });
  });

  it("markRead 返回 true 即已落盘（无需 flush）；重启后读回，正常退出保留", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    await expect(store.markRead(ACCOUNT_A, "s1", "reply-1")).resolves.toBe(true);
    // 未调用 flush，resolve 时文件必须已经在磁盘上
    expect(readFile(ACCOUNT_A)).toEqual({
      version: 1, read_positions: { s1: "reply-1" },
    });

    const restarted = new SessionReadStore();
    restarted.bindAccount(ACCOUNT_A);
    expect(restarted.positions(ACCOUNT_A)).toEqual({ s1: "reply-1" });
  });

  it("并发 markRead 串行落盘，最终文件包含全部标记且都得到确认", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    const results = await Promise.all([
      store.markRead(ACCOUNT_A, "s1", "r1"),
      store.markRead(ACCOUNT_A, "s2", "r2"),
      store.markRead(ACCOUNT_A, "s3", "r3"),
    ]);
    expect(results).toEqual([true, true, true]);
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ s1: "r1", s2: "r2", s3: "r3" });
  });

  it("同一提交链：标读 A 与删除 B 连续入队，重启后 A 为新位且 B 不复活", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, [
      { session_id: "sA", unread_position: "old" },
      { session_id: "sB", unread_position: "rb" },
    ]);
    await store.flush();
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ sA: "old", sB: "rb" });

    // 连续入队：mark 尚未落盘时立刻 remove 另一会话，不得以预捕获旧表覆盖较新标记
    const marking = store.markRead(ACCOUNT_A, "sA", "new");
    store.remove(ACCOUNT_A, "sB");
    await expect(marking).resolves.toBe(true);
    await store.flush();

    expect(store.positions(ACCOUNT_A)).toEqual({ sA: "new" });
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ sA: "new" });

    const restarted = new SessionReadStore();
    restarted.bindAccount(ACCOUNT_A);
    expect(restarted.positions(ACCOUNT_A)).toEqual({ sA: "new" });
  });

  it("首次种子写失败后同位置 mark 不假确认：必须实际重新落盘成功才 ok", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const rename = vi.spyOn(fsp, "rename")
      .mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "EIO" }));
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s1", unread_position: "r1" }]);
    await store.flush();
    // 种子失败：内存不提交种子（不靠额外缓存掩盖），只记告警
    expect(store.positions(ACCOUNT_A)).toEqual({});
    expect(readFileSafe(ACCOUNT_A)).toBeNull();

    await expect(store.markRead(ACCOUNT_A, "s1", "r1")).resolves.toBe(true);
    expect(rename).toHaveBeenCalledTimes(2);
    expect(store.positions(ACCOUNT_A)).toEqual({ s1: "r1" });
    expect(readFile(ACCOUNT_A)).toEqual({ version: 1, read_positions: { s1: "r1" } });
    expect(warn).toHaveBeenCalled();
  });

  it("写入失败返回 false 并回滚内存标记，不把排队说成已保存；告警零正文", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // target 变成目录：read 失败按首次无文件，rename 到目录失败 → 写入 ack false
    mkdirSync(fileOf(ACCOUNT_A), { recursive: true });

    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    await expect(store.markRead(ACCOUNT_A, "secret-session", "secret-reply")).resolves.toBe(false);
    expect(store.positions(ACCOUNT_A)).toEqual({});
    const dir = path.join(root, "accounts", ACCOUNT_A);
    expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("secret-session");
    expect(logged).not.toContain("secret-reply");
  });

  it("按账号隔离文件；登出只清内存；切账号重载磁盘位置", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, []);
    await expect(store.markRead(ACCOUNT_A, "s-a", "r-a")).resolves.toBe(true);

    store.bindAccount(ACCOUNT_B);
    expect(store.positions(ACCOUNT_B)).toEqual({});
    store.seedFromSnapshot(ACCOUNT_B, []);
    await expect(store.markRead(ACCOUNT_B, "s-b", "r-b")).resolves.toBe(true);
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ "s-a": "r-a" });
    expect(readFile(ACCOUNT_B).read_positions).toEqual({ "s-b": "r-b" });

    store.bindAccount(ACCOUNT_A);
    expect(store.positions(ACCOUNT_A)).toEqual({ "s-a": "r-a" });

    // 登出只清内存，不删除账号文件
    store.bindAccount(null);
    expect(store.positions(ACCOUNT_A)).toBeNull();
    expect(existsSync(fileOf(ACCOUNT_A))).toBe(true);
    expect(existsSync(fileOf(ACCOUNT_B))).toBe(true);

    store.bindAccount(ACCOUNT_B);
    expect(store.positions(ACCOUNT_B)).toEqual({ "s-b": "r-b" });
  });

  it("账号不匹配时读写一律 no-op（旧生命周期不能动当前账号绑定）", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_B, [{ session_id: "b1", unread_position: "rb1" }]);
    store.remove(ACCOUNT_B, "b1");
    await expect(store.markRead(ACCOUNT_B, "b1", "rb1")).resolves.toBe(false);
    expect(store.positions(ACCOUNT_B)).toBeNull();
    expect(store.positions(ACCOUNT_A)).toEqual({});
    expect(existsSync(fileOf(ACCOUNT_B))).toBe(false);
  });
});

describe("SessionReadStore 首次种子与损坏处理", () => {
  it("首次无文件：以首帧快照当前位置作已读种子并落盘，后续快照不再覆盖", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    expect(store.positions(ACCOUNT_A)).toEqual({});
    expect(existsSync(fileOf(ACCOUNT_A))).toBe(false);

    store.seedFromSnapshot(ACCOUNT_A, [
      { session_id: "s1", unread_position: "r1" },
      { session_id: "s2", unread_position: null },
      { session_id: "s3", unread_position: "r3" },
    ]);
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({ s1: "r1", s3: "r3" });
    expect(readFile(ACCOUNT_A)).toEqual({
      version: 1, read_positions: { s1: "r1", s3: "r3" },
    });

    // 文件已建立后不再以快照重播种（新终态保留为未查看）
    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s1", unread_position: "r-new" }]);
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({ s1: "r1", s3: "r3" });

    const restarted = new SessionReadStore();
    restarted.bindAccount(ACCOUNT_A);
    expect(restarted.positions(ACCOUNT_A)).toEqual({ s1: "r1", s3: "r3" });
  });

  it("文件损坏：按首次无文件处理并记警告日志（零正文），首帧种子覆盖坏文件", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = path.join(root, "accounts", ACCOUNT_A);
    mkdirSync(dir, { recursive: true });
    writeFileSync(fileOf(ACCOUNT_A), "{not-json secret-title");

    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    expect(store.positions(ACCOUNT_A)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain("secret-title");
    expect(logged).not.toContain("s1");

    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s1", unread_position: "r1" }]);
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({ s1: "r1" });
    expect(readFile(ACCOUNT_A)).toEqual({ version: 1, read_positions: { s1: "r1" } });
  });

  it("结构非法同样视为损坏（不静默当作全已读）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = path.join(root, "accounts", ACCOUNT_A);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      fileOf(ACCOUNT_A),
      JSON.stringify({ version: 1, read_positions: { s1: 123 } }),
    );

    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    expect(store.positions(ACCOUNT_A)).toEqual({});
    expect(warn).toHaveBeenCalledTimes(1);
    // 损坏后按首次无文件处理：首帧快照仍会播种
    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s1", unread_position: "r1" }]);
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({ s1: "r1" });
  });

  it("已存在的合法空文件不再播种（尊重用户清空后的状态）", async () => {
    const dir = path.join(root, "accounts", ACCOUNT_A);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      fileOf(ACCOUNT_A),
      JSON.stringify({ version: 1, read_positions: {} }),
    );
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, [{ session_id: "s1", unread_position: "r1" }]);
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({});
  });
});

describe("SessionReadStore 会话移除裁剪", () => {
  it("移除会话时删除并落盘，重启后不残留", async () => {
    const store = new SessionReadStore();
    store.bindAccount(ACCOUNT_A);
    store.seedFromSnapshot(ACCOUNT_A, [
      { session_id: "s1", unread_position: "r1" },
      { session_id: "s2", unread_position: "r2" },
    ]);
    await store.flush();

    store.remove(ACCOUNT_A, "s1");
    await store.flush();
    expect(store.positions(ACCOUNT_A)).toEqual({ s2: "r2" });
    expect(readFile(ACCOUNT_A).read_positions).toEqual({ s2: "r2" });

    const restarted = new SessionReadStore();
    restarted.bindAccount(ACCOUNT_A);
    expect(restarted.positions(ACCOUNT_A)).toEqual({ s2: "r2" });
  });
});
