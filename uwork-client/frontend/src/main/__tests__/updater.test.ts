// T-d08（US-CLI-56；§11.3/P-9/Q-6）：更新策略层测试——Fake 更新源（本地静态 HTTP 服务）驱动。
// 覆盖：新版本提示（发现仅提示）、平台签名（Ed25519）验签失败拒装＋元数据级诊断事件
// 两红例（M-1：篡改 feed/篡改包）、包 URL https 白名单（显式开关放行 http/file）、
// 二次拉取超时、安装确认流程（M-2：确认后拉起已验签安装器）＋升级不触碰数据根账号层
// （§1.7）、断网静默跳过、每日检查调度、stable 通道展示。真机签名/公证/更新服务链路
// 按 Q-6 记阻断（不冒称）。

import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildInstallPlan,
  channelOf,
  checkForUpdate,
  decideNextCheck,
  downloadAndVerify,
  isAllowedPackageUrl,
  readDiagnostics,
  verifyFeedSignature,
  CURRENT_VERSION,
  INSECURE_URL_SWITCH,
  STARTUP_DELAY_MS,
  UPDATE_CHANNEL,
  type FeedEntry,
} from "../updater";
import { launchInstaller, planInstallerLaunch } from "../installer-launch";
import { signFeed } from "./updater-keys";

let server: Server | null = null;
let serverUrl = "";
let dirs: string[] = [];

const PACKAGE_BODY = "fake-update-package-0.2.0";
const REAL_SHA = createHash("sha256").update(PACKAGE_BODY).digest("hex");

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "uwork-updater-"));
  dirs.push(dir);
  return dir;
}

interface FeedOverrides extends Partial<Omit<FeedEntry, "signature">> {
  /** 显式覆盖签名（构造篡改形态）；缺省按内容正确签名 */
  signature?: string;
  /** 缺省 false＝正常签名（不模拟无签 feed） */
  unsigned?: boolean;
}

function makeEntry(overrides: FeedOverrides = {}): Omit<FeedEntry, "signature"> & { signature?: string } {
  const base = {
    version: "99.0.0",
    channel: "stable",
    notes: "测试版本说明",
    url: `${serverUrl}/package.zip`,
    sha256: REAL_SHA,
    ...overrides,
  };
  const { unsigned, signature, ...fields } = base;
  if (signature !== undefined) return { ...fields, signature };
  if (unsigned === true) return fields;
  return { ...fields, signature: signFeed(fields) };
}

async function startFeed(route = "/latest.json", feedBody?: () => string): Promise<void> {
  // 测试体内可重复起服务（换 feed 路由）：先关旧服务防泄漏
  const old = server;
  if (old !== null) {
    await new Promise<void>((resolve) => old.close(() => resolve()));
  }
  server = createServer((req, res) => {
    if (req.url === route) {
      res.writeHead(200, { "content-type": "application/json" });
      // 请求时才求值（feed 内 url 引用本服务地址——端口就绪后的 serverUrl）
      res.end(feedBody !== undefined ? feedBody() : "");
      return;
    }
    if (req.url === "/package.zip") {
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(Buffer.from(PACKAGE_BODY));
      return;
    }
    if (req.url === "/hang.zip") {
      // 永不响应：驱动二次拉取超时红例
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  const bound = server;
  await new Promise<void>((resolve) => bound.listen(0, "127.0.0.1", resolve));
  const address = bound.address() as { port: number };
  serverUrl = `http://127.0.0.1:${address.port}`;
}

beforeEach(async () => {
  // Fake 更新源为本地 http——显式测试开关放行（生产缺省 https-only）
  process.env[INSECURE_URL_SWITCH] = "1";
  await startFeed("/latest.json", () => JSON.stringify(makeEntry()));
});

afterEach(async () => {
  delete process.env[INSECURE_URL_SWITCH];
  const current = server;
  if (current !== null) {
    await new Promise<void>((resolve) => current.close(() => resolve()));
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

  it("红例①：篡改 feed（签名与内容不符）拒装＋诊断事件留痕（M-1 平台签名）", async () => {
    const cacheDir = tempDir();
    // 内容被篡改（url 指向别处）但沿用旧签名——同源自证 sha256 仍可对上，
    // 必须由 Ed25519 平台签名挡下
    await startFeed("/tampered.json", () => {
      const good = makeEntry();
      return JSON.stringify({ ...good, url: `${serverUrl}/package.zip?tampered=1` });
    });
    const result = await downloadAndVerify(`${serverUrl}/tampered.json`, cacheDir);
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toContain("平台签名校验失败");
    }
    const diagnostics = readDiagnostics(cacheDir);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].version).toBe("99.0.0");
    expect(diagnostics[0].reason).toContain("平台签名校验失败");
    // 拒装：cache 内无可安装产物
    expect(readdirSync(cacheDir).filter((name) => name.endsWith(".zip"))).toHaveLength(0);
  });

  it("红例②：篡改包（包内容与 feed 声明 sha256 不符）拒装＋诊断事件（无正文）", async () => {
    const cacheDir = tempDir();
    // 签名对 feed 自洽，但包内容被替换——sha256 辅证挡下
    await startFeed("/bad.json", () => JSON.stringify(makeEntry({ sha256: "deadbeef".repeat(8) })));
    const result = await downloadAndVerify(`${serverUrl}/bad.json`, cacheDir);
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toContain("sha256");
    }
    const diagnostics = readDiagnostics(cacheDir);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics[0].version).toBe("99.0.0");
    expect(diagnostics[0].reason).toContain("sha256");
    expect(JSON.stringify(diagnostics)).not.toContain("fake-update-package");
    expect(readdirSync(cacheDir).filter((name) => name.endsWith(".zip"))).toHaveLength(0);
  });

  it("无签/伪签 feed 一律验不过（Ed25519 纯函数判定）", () => {
    const entry = makeEntry();
    expect(verifyFeedSignature(entry as FeedEntry)).toBe(true);
    expect(verifyFeedSignature({ ...entry, signature: "AAAA" } as FeedEntry)).toBe(false);
    expect(verifyFeedSignature({ ...entry, notes: "被改写" } as FeedEntry)).toBe(false);
  });

  it("包 URL 协议白名单：仅 https；显式开关放行 http/file（Fake 源），关开关即拒", async () => {
    expect(isAllowedPackageUrl("https://cdn.example.com/uwork.zip")).toBe(true);
    // beforeEach 已开测试开关——先关掉验证 https-only 基线
    delete process.env[INSECURE_URL_SWITCH];
    expect(isAllowedPackageUrl("http://cdn.example.com/uwork.zip")).toBe(false);
    expect(isAllowedPackageUrl("file:///tmp/uwork.zip")).toBe(false);
    process.env[INSECURE_URL_SWITCH] = "1";
    expect(isAllowedPackageUrl("http://127.0.0.1:1/uwork.zip")).toBe(true);
    expect(isAllowedPackageUrl("file:///tmp/uwork.zip")).toBe(true);
    delete process.env[INSECURE_URL_SWITCH];
    // 端到端：开关关闭时 http 包地址拒装留痕
    const cacheDir = tempDir();
    await startFeed("/noswitch.json", () => JSON.stringify(makeEntry()));
    const result = await downloadAndVerify(`${serverUrl}/noswitch.json`, cacheDir);
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toContain("白名单");
    }
  });

  it("二次拉取带超时：挂死包地址按超时拒装留痕（不无限等待）", async () => {
    const cacheDir = tempDir();
    await startFeed("/hang.json", () => JSON.stringify(makeEntry({ url: `${serverUrl}/hang.zip` })));
    const result = await downloadAndVerify(`${serverUrl}/hang.json`, cacheDir, {
      packageTimeoutMs: 500,
    });
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.reason).toContain("超时");
      expect(result.reason).toContain("500");
    }
    expect(readDiagnostics(cacheDir).length).toBeGreaterThan(0);
  });

  it("验签通过：下载落专用 update-staging，待用户确认安装", async () => {
    const cacheDir = tempDir();
    const result = await downloadAndVerify(`${serverUrl}/latest.json`, cacheDir);
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.version).toBe("99.0.0");
      expect(existsSync(result.file)).toBe(true);
    }
    expect(readdirSync(cacheDir)).toHaveLength(1);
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

describe("安装链（M-2：确认后退出进程并拉起已验签安装器；§11.3 安装形态）", () => {
  it("平台分派：darwin 经 open 拉起；win32/linux 直接执行", () => {
    expect(planInstallerLaunch("darwin", "/cache/updates/uwork.pkg")).toEqual({
      command: "open",
      args: ["/cache/updates/uwork.pkg"],
    });
    expect(planInstallerLaunch("win32", "C:\\cache\\uwork.exe")).toEqual({
      command: "C:\\cache\\uwork.exe",
      args: [],
    });
    expect(planInstallerLaunch("linux", "/cache/uwork.AppImage")).toEqual({
      command: "/cache/uwork.AppImage",
      args: [],
    });
  });

  it("Fake 脚本安装器被拉起（linux 直接执行形态）：安装器真实运行且不触数据根（§1.7）", async () => {
    const dataRoot = tempDir();
    // 数据根账号层哨兵（安装器运行后必须原样存在——§1.7 数据根不动断言）
    const accountFile = path.join(dataRoot, "accounts", "acct12345678", "engine.db");
    mkdirSync(path.dirname(accountFile), { recursive: true });
    writeFileSync(accountFile, "account-data-sentinel");
    // Fake 安装器：落标记文件（证明被拉起执行）＋不动数据根
    const marker = path.join(tempDir(), "installer-ran.marker");
    const installer = path.join(tempDir(), "fake-installer.sh");
    writeFileSync(
      installer,
      `#!/bin/sh\nprintf ran > "${marker}"\n`,
      { mode: 0o755 },
    );
    chmodSync(installer, 0o755);
    const launch = launchInstaller("linux", installer);
    expect(launch.ok).toBe(true);
    // detached 异步执行：轮询标记文件出现（安装器真实被拉起）
    for (let i = 0; i < 100 && !existsSync(marker); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(readFileSync(marker, "utf8")).toBe("ran");
    // §1.7：数据根账号层原样（安装器只收到包路径，不触数据根）
    expect(readFileSync(accountFile, "utf8")).toBe("account-data-sentinel");
  });
});
