import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ root: "", logs: "", tmp: "" }));

vi.mock("../paths", () => ({
  logsDir: () => mocks.logs,
  tmpDir: () => mocks.tmp,
}));

import {
  consumeCleanExitMarker,
  hasKernelExitEvidence,
  writeCleanExitMarker,
  writeKernelExitEvidence,
} from "../log-cleanup";

const KEY = "qz4m2xk7ab3c";

describe("kernel-exit 证据与正常退出标记", () => {
  beforeEach(() => {
    mocks.root = mkdtempSync(path.join(tmpdir(), "uwork-exit-evidence-"));
    mocks.logs = path.join(mocks.root, "logs");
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

    expect(file).toBe(path.join(mocks.logs, "kernel-exit.log"));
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
    const content = readFileSync(path.join(mocks.logs, "kernel-exit.log"), "utf8");
    expect(content).toContain("2026-12-22T10:01:00.000+08:00");
    expect(content).toContain("signal=SIGKILL");
    expect(content).toContain("exit_code=none");
    expect(content).not.toContain("first-marker");
    expect(content).not.toContain("second-marker");
    expect(readdirSync(mocks.logs)).toEqual(["kernel-exit.log"]);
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
    expect(file).toBe(path.join(mocks.logs, "kernel-exit.log"));
    expect(readFileSync(file, "utf8")).toContain("account_key=bootstrap");
  });

  it("hasKernelExitEvidence 只认单文件 kernel-exit.log", () => {
    mkdirSync(mocks.logs, { recursive: true });
    writeFileSync(path.join(mocks.logs, "kernel-exit-account-a.log"), "bad");
    expect(hasKernelExitEvidence()).toBe(false);

    writeFileSync(path.join(mocks.logs, "kernel-exit.log"), "ok");
    expect(hasKernelExitEvidence()).toBe(true);
  });

  it("正常退出标记写入后可被消费一次", () => {
    expect(consumeCleanExitMarker()).toBe(false);
    expect(writeCleanExitMarker()).toBe(true);
    expect(consumeCleanExitMarker()).toBe(true);
    expect(consumeCleanExitMarker()).toBe(false);
  });

  it("退出标记路径在 tmp 目录内", () => {
    writeCleanExitMarker();
    expect(existsSync(path.join(mocks.tmp, "clean-exit.marker"))).toBe(true);
  });
});
