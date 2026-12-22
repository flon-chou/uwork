import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ root: "", logs: "", crash: "", tmp: "" }));

vi.mock("../paths", () => ({
  logsDir: () => mocks.logs,
  crashDir: () => mocks.crash,
  tmpDir: () => mocks.tmp,
}));

import {
  cleanupCrashDir,
  cleanupLogsDir,
  consumeCleanExitMarker,
  CRASH_MAX_AGE_MS,
  CRASH_SOFT_LIMIT_BYTES,
  familyOfLogFile,
  hasKernelExitEvidence,
  LOGS_SOFT_LIMIT_BYTES,
  writeCleanExitMarker,
  writeKernelExitEvidence,
} from "../log-cleanup";

const KEY = "qz4m2xk7ab3c";
const OTHER_KEY = "t35mr2rnnqxc";

function touch(file: string, content: string, mtimeMs?: number): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (mtimeMs !== undefined) {
    const at = new Date(mtimeMs);
    utimesSync(file, at, at);
  }
  return file;
}

describe("日志族识别", () => {
  it("保留上限保持较小体积且保留期 7 天", () => {
    expect(LOGS_SOFT_LIMIT_BYTES).toBe(100 * 1024 * 1024);
    expect(CRASH_SOFT_LIMIT_BYTES).toBe(100 * 1024 * 1024);
    expect(CRASH_MAX_AGE_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("只接受 main.log*、kernel-<合法 key>.log*、kernel-exit-<合法 key>.log", () => {
    expect(familyOfLogFile("main.log")).toBe("main");
    expect(familyOfLogFile("main.log.3")).toBe("main");
    expect(familyOfLogFile(`kernel-${KEY}.log`)).toBe(`kernel-${KEY}`);
    expect(familyOfLogFile(`kernel-${KEY}.log.2`)).toBe(`kernel-${KEY}`);
    expect(familyOfLogFile(`kernel-exit-${KEY}.log`)).toBe(`kernel-${KEY}`);
    expect(familyOfLogFile("kernel-bootstrap.log")).toBe("kernel-bootstrap");
    expect(familyOfLogFile("kernel-exit-bootstrap.log")).toBe("kernel-bootstrap");
    expect(familyOfLogFile("kernel-account-a.log")).toBeNull();
    expect(familyOfLogFile("kernel-exit-account-a.log")).toBeNull();
    expect(familyOfLogFile(`kernel-exit-${KEY}.log.1`)).toBeNull();
    expect(familyOfLogFile("other.txt")).toBeNull();
  });
});

describe("cleanupLogsDir", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-cleanup-logs-"));
    mocks.logs = path.join(mocks.root, "logs");
    mocks.crash = path.join(mocks.root, "crash");
    mocks.tmp = path.join(mocks.root, "tmp");
    mkdirSync(mocks.logs, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(mocks.logs)) chmodSync(mocks.logs, 0o700);
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("超限时按最旧写入的账号日志族整族删除并保护 main/活跃族", () => {
    const base = Date.parse("2026-12-22T00:00:00Z");
    touch(path.join(mocks.logs, "main.log"), "m".repeat(100), base + 4000);
    touch(path.join(mocks.logs, `kernel-${KEY}.log`), "a".repeat(100), base + 1000);
    touch(path.join(mocks.logs, `kernel-${KEY}.log.1`), "a".repeat(100), base + 1000);
    touch(path.join(mocks.logs, `kernel-exit-${KEY}.log`), "e".repeat(50), base + 1000);
    touch(path.join(mocks.logs, `kernel-${OTHER_KEY}.log`), "b".repeat(100), base + 2000);
    touch(path.join(mocks.logs, "unrelated.txt"), "z".repeat(100), base + 3000);

    const result = cleanupLogsDir({ maxTotalBytes: 400, protectedAccountKeys: [OTHER_KEY] });

    expect(result.removedFamilies).toEqual([`kernel-${KEY}`]);
    expect(result.totalBytes).toBe(200);
    expect(result.overLimit).toBe(false);
    expect(existsSync(path.join(mocks.logs, `kernel-${KEY}.log`))).toBe(false);
    expect(existsSync(path.join(mocks.logs, `kernel-exit-${KEY}.log`))).toBe(false);
    expect(existsSync(path.join(mocks.logs, "main.log"))).toBe(true);
    expect(existsSync(path.join(mocks.logs, `kernel-${OTHER_KEY}.log`))).toBe(true);
    expect(existsSync(path.join(mocks.logs, "unrelated.txt"))).toBe(true);
  });

  it("仅剩受保护族时返回 overLimit 且不删除", () => {
    touch(path.join(mocks.logs, "main.log"), "m".repeat(200));
    touch(path.join(mocks.logs, `kernel-${KEY}.log`), "a".repeat(200));

    const result = cleanupLogsDir({ maxTotalBytes: 100, protectedAccountKeys: [KEY] });

    expect(result.removedFamilies).toEqual([]);
    expect(result.totalBytes).toBe(400);
    expect(result.overLimit).toBe(true);
    expect(existsSync(path.join(mocks.logs, "main.log"))).toBe(true);
    expect(existsSync(path.join(mocks.logs, `kernel-${KEY}.log`))).toBe(true);
  });

  it("删除失败不标记已删除并返回 overLimit", () => {
    touch(path.join(mocks.logs, `kernel-${KEY}.log`), "a".repeat(200));
    touch(path.join(mocks.logs, `kernel-${OTHER_KEY}.log`), "b".repeat(200), Date.now() - 5000);
    chmodSync(mocks.logs, 0o500);

    const result = cleanupLogsDir({ maxTotalBytes: 100 });

    expect(result.removedFamilies).toEqual([]);
    expect(result.overLimit).toBe(true);
    expect(existsSync(path.join(mocks.logs, `kernel-${OTHER_KEY}.log`))).toBe(true);
  });

  it("目录不存在视为空", () => {
    rmSync(mocks.logs, { recursive: true, force: true });
    expect(cleanupLogsDir()).toEqual({ removedFamilies: [], totalBytes: 0, overLimit: false });
  });
});

describe("cleanupCrashDir", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-cleanup-crash-"));
    mocks.logs = path.join(mocks.root, "logs");
    mocks.crash = path.join(mocks.root, "crash");
    mocks.tmp = path.join(mocks.root, "tmp");
    mkdirSync(mocks.crash, { recursive: true });
  });

  afterEach(() => {
    if (existsSync(mocks.crash)) chmodSync(mocks.crash, 0o700);
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("先删超过 7 天，再按最旧 mtime 删至容量上限", () => {
    const now = Date.parse("2026-12-22T00:00:00Z");
    const day = 24 * 60 * 60 * 1000;
    touch(path.join(mocks.crash, "old.dmp"), "o".repeat(50), now - 8 * day);
    touch(path.join(mocks.crash, "oldest.dmp"), "a".repeat(100), now - 2 * day);
    touch(path.join(mocks.crash, "middle.dmp"), "b".repeat(100), now - 1 * day);
    touch(path.join(mocks.crash, "fresh.dmp"), "c".repeat(100), now - 1000);

    const result = cleanupCrashDir({ maxAgeMs: 7 * day, maxTotalBytes: 250, now });

    expect(result.removed).toBe(2);
    expect(result.totalBytes).toBe(200);
    expect(result.overLimit).toBe(false);
    expect(existsSync(path.join(mocks.crash, "old.dmp"))).toBe(false);
    expect(existsSync(path.join(mocks.crash, "oldest.dmp"))).toBe(false);
    expect(existsSync(path.join(mocks.crash, "middle.dmp"))).toBe(true);
    expect(existsSync(path.join(mocks.crash, "fresh.dmp"))).toBe(true);
  });

  it("删除失败保留剩余量并返回 overLimit", () => {
    const now = Date.parse("2026-12-22T00:00:00Z");
    touch(path.join(mocks.crash, "a.dmp"), "a".repeat(200), now - 1000);
    chmodSync(mocks.crash, 0o500);

    const result = cleanupCrashDir({ maxTotalBytes: 100, now });

    expect(result.removed).toBe(0);
    expect(result.totalBytes).toBe(200);
    expect(result.overLimit).toBe(true);
  });

  it("目录不存在视为空", () => {
    rmSync(mocks.crash, { recursive: true, force: true });
    expect(cleanupCrashDir()).toEqual({ removed: 0, totalBytes: 0, overLimit: false });
  });
});

describe("kernel-exit 证据与正常退出标记", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-exit-evidence-"));
    mocks.logs = path.join(mocks.root, "logs");
    mocks.crash = path.join(mocks.root, "crash");
    mocks.tmp = path.join(mocks.root, "tmp");
  });

  afterEach(() => {
    rmSync(mocks.root, { recursive: true, force: true });
  });

  it("kernel-exit 只写安全元数据，不写 stderr 原文", () => {
    const tail = "用户正文 marker-secret";
    const file = writeKernelExitEvidence(mocks.logs, KEY, {
      timestamp: "2026-12-22T10:00:00.000+08:00",
      exitCode: 1,
      signal: null,
      stderrTail: tail,
    });

    expect(file).toBe(path.join(mocks.logs, `kernel-exit-${KEY}.log`));
    const content = readFileSync(file, "utf8");
    expect(content).toContain("2026-12-22T10:00:00.000+08:00");
    expect(content).toContain("kernel.exit");
    expect(content).toContain(`account_key=${KEY}`);
    expect(content).toContain("exit_code=1");
    expect(content).toContain("signal=none");
    expect(content).toContain(`stderr_tail_bytes=${Buffer.byteLength(tail, "utf8")}`);
    expect(content).toContain(
      `stderr_tail_sha256=${createHash("sha256").update(tail, "utf8").digest("hex")}`,
    );
    expect(content).not.toContain("marker-secret");
    expect(content).not.toContain("用户正文");
  });

  it("覆盖式单份：重复写入不追加不产生第二份", () => {
    mkdirSync(mocks.logs, { recursive: true });
    writeKernelExitEvidence(mocks.logs, KEY, {
      timestamp: "2026-12-22T10:00:00.000+08:00",
      exitCode: 1,
      signal: null,
      stderrTail: "first-marker",
    });
    writeKernelExitEvidence(mocks.logs, KEY, {
      timestamp: "2026-12-22T10:01:00.000+08:00",
      exitCode: null,
      signal: "SIGKILL",
      stderrTail: "second-marker",
    });
    const content = readFileSync(path.join(mocks.logs, `kernel-exit-${KEY}.log`), "utf8");
    expect(content).toContain("2026-12-22T10:01:00.000+08:00");
    expect(content).toContain("signal=SIGKILL");
    expect(content).toContain("exit_code=none");
    expect(content).not.toContain("first-marker");
    expect(content).not.toContain("second-marker");
    expect(readdirSync(mocks.logs)).toEqual([`kernel-exit-${KEY}.log`]);
  });

  it("非法账号键拒绝写文件，null 归为 bootstrap", () => {
    expect(() =>
      writeKernelExitEvidence(mocks.logs, "../evil", {
        timestamp: "2026-12-22T10:00:00.000+08:00",
        exitCode: 1,
        signal: null,
        stderrTail: "",
      }),
    ).toThrow();
    expect(() =>
      writeKernelExitEvidence(mocks.logs, "account-a", {
        timestamp: "2026-12-22T10:00:00.000+08:00",
        exitCode: 1,
        signal: null,
        stderrTail: "",
      }),
    ).toThrow();

    const file = writeKernelExitEvidence(mocks.logs, null, {
      timestamp: "2026-12-22T10:00:00.000+08:00",
      exitCode: 1,
      signal: null,
      stderrTail: "",
    });
    expect(file).toBe(path.join(mocks.logs, "kernel-exit-bootstrap.log"));
  });

  it("hasKernelExitEvidence 只扫描合法 kernel-exit 文件名", () => {
    mkdirSync(mocks.logs, { recursive: true });
    writeFileSync(path.join(mocks.logs, "kernel-exit-account-a.log"), "bad");
    expect(hasKernelExitEvidence()).toBe(false);

    writeFileSync(path.join(mocks.logs, `kernel-exit-${KEY}.log`), "ok");
    expect(hasKernelExitEvidence()).toBe(true);
  });

  it("正常退出标记写入后可被消费一次", () => {
    expect(consumeCleanExitMarker()).toBe(false);
    expect(writeCleanExitMarker()).toBe(true);
    expect(consumeCleanExitMarker()).toBe(true);
    expect(consumeCleanExitMarker()).toBe(false);
  });
});
