import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ logs: "" }));

vi.mock("../paths", () => ({ logsDir: () => mocks.logs }));

import {
  configureMainLogging,
  formatLogLine,
  formatScalar,
  mainLog,
  parseLogLevel,
  resolvedLogLevel,
  rotateIfNeeded,
} from "../logging";

function logFile(): string {
  return path.join(mocks.logs, "main.log");
}

function readLog(): string {
  return readFileSync(logFile(), "utf8");
}

describe("主进程 logger 安全标量与行格式", () => {
  beforeEach(() => {
    mocks.logs = mkdtempSync(path.join(tmpdir(), "uwork-logging-"));
    delete process.env.UWORK_LOG_LEVEL;
    configureMainLogging();
  });

  afterEach(() => {
    delete process.env.UWORK_LOG_LEVEL;
    configureMainLogging();
    rmSync(mocks.logs, { recursive: true, force: true });
  });

  it("formatScalar 只接受字符串/数字/布尔", () => {
    expect(formatScalar("ok")).toBe("ok");
    expect(formatScalar(42)).toBe("42");
    expect(formatScalar(true)).toBe("true");
    expect(formatScalar("has space")).toBe('"has space"');
    expect(formatScalar({ message: "secret" })).toBeNull();
    expect(formatScalar(new Error("secret"))).toBeNull();
    expect(formatScalar(["secret"])).toBeNull();
    expect(formatScalar(() => "secret")).toBeNull();
    expect(formatScalar(null)).toBeNull();
    expect(formatScalar(undefined)).toBeNull();
    expect(formatScalar(Number.NaN)).toBeNull();
  });

  it("对象/Error/数组不进入日志", () => {
    const line = formatLogLine("INFO", "main", "event", {
      value: { message: "secret" } as never,
      error: new Error("secret") as never,
      list: ["secret"] as never,
    });
    expect(line).not.toContain("secret");
    expect(line).not.toContain("[object");
    expect(line).toBe(`${line.split(" ")[0]} INFO main event`);
  });

  it("行格式为 ISO-8601 毫秒带偏移 + 级别 + logger + 事件 + 固定键值", () => {
    const date = new Date("2026-12-22T10:21:05.482+08:00");
    const line = formatLogLine(
      "INFO",
      "main",
      "kernel.start",
      { account_key: "qz4m2xk7ab3c", port: 18100, retry: false },
      date,
    );
    expect(line).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2} INFO main kernel\.start account_key=qz4m2xk7ab3c port=18100 retry=false$/,
    );
  });

  it("事件与字段键清理 CR/LF 且非法键被丢弃，值保持单行", () => {
    const line = formatLogLine("WARN", "main", "event\r\nnext", {
      "bad-key": "drop",
      ok_key: "line1\nline2",
    });
    expect(line).not.toContain("\n");
    expect(line).toContain("event next");
    expect(line).not.toContain("bad-key");
    expect(line).toContain('ok_key="line1\\nline2"');
  });

  it("非法级别回落 INFO，只记固定事件与长度，不回显原始环境值", () => {
    process.env.UWORK_LOG_LEVEL = "marker-secret";
    configureMainLogging();
    expect(resolvedLogLevel()).toBe("INFO");

    const content = readLog();
    expect(content).toContain("log.level_invalid");
    expect(content).toContain("raw_length=13");
    expect(content).not.toContain("marker-secret");
  });

  it("parseLogLevel 归一大小写并把未设/非法值回落 INFO", () => {
    expect(parseLogLevel(undefined)).toBe("INFO");
    expect(parseLogLevel("")).toBe("INFO");
    expect(parseLogLevel("debug")).toBe("DEBUG");
    expect(parseLogLevel("WARN")).toBe("WARN");
    expect(parseLogLevel("error")).toBe("ERROR");
    expect(parseLogLevel("verbose")).toBe("INFO");
  });

  it("级别阈值：默认 INFO 不写 DEBUG，WARN 档丢弃 INFO", () => {
    mainLog("DEBUG", "main", "debug.event");
    mainLog("INFO", "main", "info.event");
    const infoContent = readLog();
    expect(infoContent).not.toContain("debug.event");
    expect(infoContent).toContain("info.event");

    process.env.UWORK_LOG_LEVEL = "WARN";
    configureMainLogging();
    mainLog("INFO", "main", "info.dropped");
    mainLog("WARN", "main", "warn.kept");
    const warnContent = readLog();
    expect(warnContent).not.toContain("info.dropped");
    expect(warnContent).toContain("warn.kept");
  });

  it("rotateIfNeeded 保持 5MB×3 轮转并依次让位", () => {
    const file = logFile();
    mkdirSync(mocks.logs, { recursive: true });
    writeFileSync(file, "a".repeat(50));
    expect(rotateIfNeeded(file, 10, { maxBytes: 100, backups: 3 })).toBe(false);

    writeFileSync(file, "b".repeat(50));
    expect(rotateIfNeeded(file, 60, { maxBytes: 100, backups: 3 })).toBe(true);
    expect(readFileSync(`${file}.1`, "utf8")).toBe("b".repeat(50));

    for (const fill of ["c", "d", "e"]) {
      writeFileSync(file, fill.repeat(60));
      rotateIfNeeded(file, 60, { maxBytes: 100, backups: 3 });
    }
    expect(readFileSync(`${file}.1`, "utf8")).toBe("e".repeat(60));
    expect(readFileSync(`${file}.2`, "utf8")).toBe("d".repeat(60));
    expect(readFileSync(`${file}.3`, "utf8")).toBe("c".repeat(60));
    expect(() => readFileSync(`${file}.4`, "utf8")).toThrow();
  });

  it("mainLog 按配置阈值轮转且族总量不超过 5MB×3", () => {
    configureMainLogging({ maxBytes: 200, backups: 3 });
    for (let i = 0; i < 20; i += 1) {
      mainLog("INFO", "main", "rotation.line", { index: i, payload: "x".repeat(40) });
    }
    expect(() => readFileSync(`${logFile()}.1`)).not.toThrow();
    expect(() => readFileSync(`${logFile()}.3`)).not.toThrow();
    expect(() => readFileSync(`${logFile()}.4`)).toThrow();
    const total = [logFile(), `${logFile()}.1`, `${logFile()}.2`, `${logFile()}.3`]
      .map((file) => readFileSync(file).byteLength)
      .reduce((sum, bytes) => sum + bytes, 0);
    expect(total).toBeLessThanOrEqual(800);
    expect(readLog()).toContain("rotation.line");
  });

  it("写失败降级 stderr，stderr 行同样只含安全字段", () => {
    const blocker = path.join(mocks.logs, "blocked");
    writeFileSync(blocker, "not a directory");
    mocks.logs = path.join(blocker, "logs");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    expect(() =>
      mainLog("ERROR", "main", "write.failed", {
        error: "TypeError",
        bad: { message: "marker-secret" } as never,
      }),
    ).not.toThrow();
    const written = stderr.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(written).toContain("write.failed error=TypeError");
    expect(written).not.toContain("marker-secret");
    stderr.mockRestore();
  });
});
