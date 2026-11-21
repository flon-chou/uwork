/**
 * 真实 Electron 身份链冒烟驱动器（T03；计划 smoke:identity 门的执行载体）。
 *
 * 职责：隔离测试库上起真实 uwork-server → 注入 server 地址与日志路径 env →
 * 驱动 `pnpm smoke:identity`（electron-vite build + electron --smoke-identity，
 * 实际 preload/IPC 链在 src/main/identity-smoke.ts）→ 汇总原始退出码 →
 * 回收 server。不承担产品运行职责；凭据只经 env 注入，不落日志。
 *
 * 运行：`node --experimental-strip-types tests/identity-smoke.ts`（Node 26 原生 TS）。
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = path.resolve(HERE, "..");
const CLIENT_ROOT = path.resolve(FRONTEND_ROOT, "..");
const REPO_ROOT = path.resolve(CLIENT_ROOT, "..");  // tests → frontend → uwork-client → 仓库根

const SERVER_PORT = 18085;
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;

function waitHttp(url: string, timeoutS: number): void {
  const deadline = Date.now() + timeoutS * 1000;
  while (Date.now() < deadline) {
    try {
      const res = spawnSync(
        "curl",
        ["-sf", "-o", "/dev/null", "--max-time", "2", `${url}/healthz`],
        { timeout: 5000 },
      );
      if (res.status === 0) return;
    } catch {
      // 未就绪
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  }
  throw new Error(`服务 ${timeoutS}s 内未就绪：${url}`);
}

async function main(): Promise<void> {
  const workdir = mkdtempSync(path.join(tmpdir(), "identity-smoke-"));
  const serverLog = path.join(workdir, "server.log");
  const dbName = "uwork_e2e_foundation";
  // 隔离库重建（DROP+CREATE+整脚本 schema；cloud_stack 白名单护栏拒非测试库名）
  spawnSync(
    "bash",
    [path.join(REPO_ROOT, "scripts", "dev", "mysql.sh"), "reset", dbName],
    { stdio: "inherit", cwd: REPO_ROOT },
  );
  // server 输出接日志文件（验证码回读依赖 DevLogMailSender 日志；凭据不落盘）
  const serverLogFd = openSync(serverLog, "w");
  const server = spawn(
    "mvn",
    [
      "-q",
      "spring-boot:run",
      "-Dspring-boot.run.profiles=dev",
      `-Dspring-boot.run.arguments=--server.port=${SERVER_PORT} --spring.datasource.url=jdbc:mysql://127.0.0.1:3306/${dbName}?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC --spring.datasource.username=uwork --spring.datasource.password=uwork`,
    ],
    {
      cwd: path.join(REPO_ROOT, "uwork-server"),
      stdio: ["ignore", serverLogFd, serverLogFd] as const,
    },
  );
  let smoke: ChildProcess | null = null;
  let exitCode = 1;
  try {
    waitHttp(SERVER_URL, 150);
    smoke = spawn("pnpm", ["smoke:identity"], {
      cwd: FRONTEND_ROOT,
      stdio: ["ignore", "pipe", "pipe"] as const,
      env: {
        ...process.env,
        UWORK_SERVER_URL: SERVER_URL,
        UWORK_SMOKE_SERVER_URL: SERVER_URL,
        UWORK_SMOKE_SERVER_LOG: serverLog,
        // 密闭化（T14 接棒）：独立数据根——共享根被历史形态残留（如旧共享 engine.db）
        // 污染时「共享根无 engine.db」的前置断言会误伤；冒烟须在全新根上复现设计前置态
        UWORK_DATA_ROOT: workdir,
      },
    });
    let output = "";
    smoke.stdout?.on("data", (chunk: Buffer) => {
      output += String(chunk);
      process.stdout.write(chunk);
    });
    smoke.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
    });
    exitCode = await new Promise<number>((resolve) => {
      smoke?.on("exit", (code) => resolve(code ?? 1));
    });
    if (exitCode !== 0) {
      console.error(`\nidentity 冒烟失败（exit=${exitCode}）`);
    }
    void output;
  } finally {
    smoke?.kill();
    server.kill("SIGTERM");
  }
  process.exit(exitCode);
}

void main();
