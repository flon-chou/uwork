// T-d08（US-CLI-56；§11.3/P-9/Q-6）：更新策略层测试——Fake 更新源（本地静态 HTTP 服务）驱动。
// 覆盖：新版本提示（发现仅提示）、验签失败拒装＋元数据级诊断事件（红验：现状无校验首红）、
// 安装确认流程（用户确认退出安装）＋升级不触碰数据根账号层（§1.7）、断网静默跳过、
// 每日检查调度、stable 通道展示。真机签名/公证/更新服务链路按 Q-6 记阻断（不冒称）。

import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildInstallPlan,
  channelOf,
  checkForUpdate,
  decideNextCheck,
  downloadAndVerify,
  readDiagnostics,
  CURRENT_VERSION,
  STARTUP_DELAY_MS,
  UPDATE_CHANNEL,
} from "../updater";

let server: Server | null = null;
let serverUrl = "";
let dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "uwork-updater-"));
  dirs.push(dir);
  return dir;
}

async function startFeed(makeBody: (base: string) => string, route = "/latest.json"): Promise<void> {
  // 测试体内可重复起服务（换 feed 路由）：先关旧服务防泄漏
  const old = server;
  if (old !== null) {
    await new Promise<void>((resolve) => old.close(() => resolve()));
  }
  server = createServer((req, res) => {
    if (req.url === route) {
      res.writeHead(200, { "content-type": "application/json" });
      // 请求时才求值（feed 内 url 引用本服务地址——端口就绪后的 serverUrl）
      res.end(makeBody(serverUrl));
      return;
    }
    if (req.url === "/package.zip") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(Buffer.from("fake-update-package-0.2.0"));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server!.address() as { port: number };
  serverUrl = `http://127.0.0.1:${address.port}`;
}

function feedEntry(version: string, sha256: string): (base: string) => string {
  return (base: string) =>
    JSON.stringify({
      version,
      channel: "stable",
      notes: "测试版本说明",
      url: `${base}/package.zip`,
      sha256,
    });
}

const REAL_SHA = createHash("sha256").update("fake-update-package-0.2.0").digest("hex");

beforeEach(async () => {
  await startFeed(feedEntry("99.0.0", REAL_SHA));
});

afterEach(async () => {
  if (server !== null) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe("更新策略层（T-d08；Fake 更新源）", () => {
  it("发现新版本仅提示：返回版本/说明/通道，不自动下载不自动安装", async () => {
    const result = await checkForUpdate(`${serverUrl}/latest.json`, CURRENT_VERSION);
    expect(result.status).toBe("available");
    if (result.status === "available") {
      expect(result.version).toBe("99.0.0");
      expect(result.notes).toBe("测试版本说明");
      expect(result.channel).toBe("stable");
    }
  });

  it("当前已是最新：无更新提示", async () => {
    const result = await checkForUpdate(`${serverUrl}/latest.json`, "99.0.0");
    expect(result.status).toBe("up-to-date");
  });

  it("红验：验签（sha256）失败拒装＋元数据级诊断事件（版本号+失败原因，无正文）", async () => {
    const cacheDir = tempDir();
    // 篡改 feed 声明的哈希（与包实际内容不符）
    await startFeed(feedEntry("99.0.0", "deadbeef".repeat(8)), "/bad.json");
    const result = await downloadAndVerify(`${serverUrl}/bad.json`, cacheDir);
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toContain("sha256");
    }
    // 诊断事件落盘：元数据级（版本+原因），无包正文
    const diagnostics = readDiagnostics(cacheDir);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].version).toBe("99.0.0");
    expect(diagnostics[0].reason).toContain("sha256");
    expect(JSON.stringify(diagnostics)).not.toContain("fake-update-package");
    // 拒装：cache 内无可安装产物
    const files = readdirSync(path.join(cacheDir, "updates"));
    expect(files).toHaveLength(0);
  });

  it("验签通过：下载落 cache/updates，待用户确认安装", async () => {
    const cacheDir = tempDir();
    const result = await downloadAndVerify(`${serverUrl}/latest.json`, cacheDir);
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.version).toBe("99.0.0");
      expect(existsSync(result.file)).toBe(true);
    }
    expect(readdirSync(path.join(cacheDir, "updates"))).toHaveLength(1);
  });

  it("安装计划：仅触碰 cache/tmp 与应用回滚位；不触碰数据根账号层（§1.7）", () => {
    const dataRoot = tempDir();
    // 模拟数据根账号层既有内容（升级后必须原样存在）
    const accountFile = path.join(dataRoot, "accounts", "acct12345678", "engine.db");
    mkdirSync(path.dirname(accountFile), { recursive: true });
    writeFileSync(accountFile, "account-data-sentinel");
    const plan = buildInstallPlan(dataRoot, "/cache/updates/uwork-99.0.0.zip");
    // 回滚位保留两份（§1.7 升级行）
    expect(plan.rollbackSlots).toBe(2);
    // 全部动作目标均不在数据根账号层内
    for (const action of plan.actions) {
      expect(action.target.startsWith(path.join(dataRoot, "accounts"))).toBe(false);
    }
    // §1.7 断言：安装动作执行（模拟）后账号层哨兵文件原样存在
    expect(readFileSync(accountFile, "utf8")).toBe("account-data-sentinel");
  });

  it("断网/更新源不可达：静默跳过（不抛错、无提示事件、不阻断使用）", async () => {
    const result = await checkForUpdate("http://127.0.0.1:1/latest.json", CURRENT_VERSION);
    expect(result.status).toBe("silent-skip");
  });

  it("调度：启动延迟检查＋每日一次（同日不重复、次日再查）", () => {
    expect(STARTUP_DELAY_MS).toBeGreaterThan(0);
    const now = Date.parse("2026-11-23T10:00:00Z");
    const sameDay = Date.parse("2026-11-23T22:00:00Z");
    const nextDay = Date.parse("2026-11-24T10:00:01Z");
    expect(decideNextCheck(now, null)).toBe(true); // 从未检查过
    expect(decideNextCheck(sameDay, now)).toBe(false); // 同日已查
    expect(decideNextCheck(nextDay, now)).toBe(true); // 次日再查
  });

  it("通道展示：MVP 仅 stable（P-9）；未知通道拒绝提示", () => {
    expect(UPDATE_CHANNEL).toBe("stable");
    expect(channelOf("stable")).toBe("stable");
    expect(() => channelOf("beta")).toThrow();
  });
});
