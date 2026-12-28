import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { dataRoot, logsDir, managedBinDir } from "./paths";
import { prependManagedBin } from "./managed-bin";
import { defaultBasePathFor, ensureDeviceSettingsInitialized } from "./settings";
import { isPortFree } from "./port-check";
import { ARTIFACT_PUBLIC_KEY } from "./artifact-key";
import { writeKernelExitEvidence } from "./log-cleanup";
import { formatTimestamp, mainLog, resolvedLogLevel } from "./logging";
import { withTraceHeader } from "./trace";
import { isAccountKey } from "../shared/safe-ids";
import { errorNameOf } from "../shared/safe-error";
import { deviceTimezone } from "./device-environment";

const clientRoot = path.resolve(__dirname, "..", "..");

function accountKeyField(accountId: string | null): Record<string, string> {
  if (accountId === null) return { account_key: "bootstrap" };
  return isAccountKey(accountId) ? { account_key: accountId } : {};
}

/** 内核票据签发（P-6；与内核 identity.sign_ticket 同格式）。 */
export function signTicket(secret: Buffer, accountId: string, ttlSeconds = 300): string {
  const subject = Buffer.from(accountId, "utf8").toString("base64");
  const expiry = String(Math.floor(Date.now() / 1000) + ttlSeconds);
  const payload = `${subject}.${expiry}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export class KernelSupervisor {
  private child: ChildProcess | null = null;
  private exitWait: Promise<void> | null = null;
  private port: number | null = null;
  private readonly secret: Buffer = randomBytes(32);
  private activeAccount: string | null = null;
  private intentionalStop = false;
  onReady: ((accountId: string | null) => Promise<void>) | null = null;
  // 生命周期串行化：并发 start/stop 会互杀对方刚 spawn 的子进程（uv 被 SIGTERM 后
  // 以 exit 143 干净退出、stderr 为空，轮询侧会误判为「内核启动即崩」），故入口互斥
  private lifecycle: Promise<unknown> = Promise.resolve();

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const result = this.lifecycle.then(op, op);
    this.lifecycle = result.catch(() => undefined);
    return result;
  }

  ticket(accountId: string, ttlSeconds = 300): string {
    return signTicket(this.secret, accountId, ttlSeconds);
  }

  get account(): string | null {
    return this.activeAccount;
  }

  /** 内核本地请求通道（renderer 经 IPC 汇入；auth 面免票据）。 */
  async request(path: string, init?: RequestInit): Promise<Response> {
    if (this.port === null) throw new Error("内核未启动");
    return fetch(`http://127.0.0.1:${this.port}${path}`, withTraceHeader(init));
  }

  /**
   * 启动内核运行时（T03；§3.2）：
   * - accountId=null：引导运行时（--account 省略；仅认证引导代理＋设备透传）。
   * - accountId=活跃账号：账号运行时（按账号根装配官方 create_app）。
   * 每次启动生成新的票据密钥（实例内随机；旧端口/旧密钥不跨启动复用）。
   */
  async start(
    accountId: string | null,
    auth: { loginToken?: string; gatewayToken?: string } = {},
  ): Promise<number> {
    return this.enqueue(() => this.startLocked(accountId, auth));
  }

  /** 串行化后的启动实现（stop 先走 stopLocked，避免对 enqueue 自等待）。 */
  private async startLocked(
    accountId: string | null,
    auth: { loginToken?: string; gatewayToken?: string } = {},
  ): Promise<number> {
    // 设备设置初始化（§11.18.1）：引导/恢复/账号/冒烟启动共用的唯一入口，
    // 先于任何内核 spawn；只有配置文件确实缺失才初始化。
    ensureDeviceSettingsInitialized(dataRoot(), defaultBasePathFor());
    await this.stopLocked(); // 切号/重启先完全停止旧运行时（任一时刻只有一个活跃运行时）
    this.intentionalStop = false;
    // 残留内核进程可能占用区间内端口——预检占用、撞上换端口重试
    let port = 0;
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = 18100 + Math.floor(Math.random() * 800);
      if (await isPortFree(candidate)) {
        port = candidate;
        break;
      }
    }
    if (port === 0) throw new Error("端口区间 18100–18899 无空闲端口（残留内核进程过多？）");
    const kernelProject = path.resolve(clientRoot, "..", "backend");
    const root = dataRoot();
    mkdirSync(root, { recursive: true });
    const managedBin = managedBinDir();
    mkdirSync(managedBin, { recursive: true });
    const args = [
      "run",
      "--project",
      kernelProject,
      "python",
      "-m",
      "uwork_kernel.assembly.app",
      "--port",
      String(port),
    ];
    if (accountId !== null) {
      args.push("--account", accountId);
    }
    this.child = spawn("uv", args, {
      // stdin 为父持有 pipe：父崩溃/强退时内核 watchdog 读 EOF 自退（§11.8）；
      // detached 建独立进程组，停止时按组回收 uv→python 孙进程（组 kill）
      stdio: ["pipe", "ignore", "pipe"],
      detached: process.platform !== "win32",
      env: {
        ...process.env,
        UWORK_KERNEL_PARENT_WATCH: "1",
        UWORK_KERNEL_SECRET: this.secret.toString("base64"),
        UWORK_DATA_ROOT: root,
        PATH: prependManagedBin(managedBin, process.env.PATH),
        UWORK_LOG_LEVEL: resolvedLogLevel(),
        UWORK_SERVER_URL: process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080",
        UWORK_PLATFORM_PUBLIC_KEY:
          process.env.UWORK_PLATFORM_PUBLIC_KEY ?? ARTIFACT_PUBLIC_KEY,
        ...(auth.loginToken === undefined ? {} : { UWORK_KERNEL_BEARER: auth.loginToken }),
        ...(auth.gatewayToken === undefined ? {} : { UWORK_GATEWAY_TOKEN: auth.gatewayToken }),
      },
    });
    const child = this.child;
    mainLog("INFO", "main", "kernel.start", {
      ...accountKeyField(accountId),
      log_level: resolvedLogLevel(),
    });
    // 收集内核 stderr（只留尾部），启动失败时透出真实报错而非笼统提示
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
    });
    child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.intentionalStop || this.child !== child) return;
      mainLog("ERROR", "main", "kernel.exit", {
        ...accountKeyField(accountId),
        ...(code === null ? {} : { exit_code: code }),
        ...(signal === null ? {} : { signal }),
      });
      try {
        writeKernelExitEvidence(logsDir(), accountId, {
          timestamp: formatTimestamp(new Date()),
          exitCode: code,
          signal,
          stderrTail,
        });
      } catch (error) {
        mainLog("WARN", "main", "kernel.exit_evidence_failed", { error: errorNameOf(error) });
      }
    });
    this.activeAccount = accountId;
    this.port = port;
    this.exitWait = new Promise((resolve) => {
      this.child?.once("exit", () => resolve());
    });
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await this.healthy(port)) {
        mainLog("INFO", "main", "kernel.ready", { ...accountKeyField(accountId), port });
        try {
          await this.pushEnvironment();
        } catch (error) {
          mainLog("WARN", "main", "kernel.environment_push_failed", {
            ...accountKeyField(accountId),
            error: errorNameOf(error),
          });
        }
        await this.onReady?.(accountId);
        return port;
      }
      if (this.child.exitCode !== null) {
        const exitCode = this.child.exitCode;
        this.child = null;
        this.port = null;
        const detail = stderrTail.trim();
        const exitHint = `exit=${exitCode}`;
        throw new Error(
          detail
            ? `内核进程启动后立即退出（${exitHint}）：${detail}`
            : `内核进程启动后立即退出（${exitHint}，无错误输出）`,
        );
      }
      await sleep(300);
    }
    throw new Error("内核服务 60s 内未就绪");
  }

  private async healthy(port: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, withTraceHeader({
        // 账号运行时票据绑定主体账号（§3.2）——探活票据必须与本运行时账号一致
        headers: { "x-uwork-kernel-ticket": this.ticket(this.activeAccount ?? "healthcheck") },
      }));
      return res.ok;
    } catch {
      return false;
    }
  }

  /** 认证状态唯一推送点；登录刷新与网关重签共用。 */
  async pushAuthState(partial: { loginToken?: string; gatewayToken?: string }): Promise<void> {
    const accountId = this.activeAccount;
    if (accountId === null) throw new Error("账号运行时未启动");
    const response = await this.request("/v1/kernel/auth", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": this.ticket(accountId),
      },
      body: JSON.stringify({
        ...(partial.loginToken === undefined ? {} : { login_token: partial.loginToken }),
        ...(partial.gatewayToken === undefined ? {} : { gateway_token: partial.gatewayToken }),
      }),
    });
    if (!response.ok) throw new Error(`内核认证状态推送失败（${response.status}）`);
  }

  /** 设备环境唯一推送点：内核就绪后与系统唤醒后各推一次（时区变更无需重启内核）。 */
  async pushEnvironment(): Promise<void> {
    const timezone = deviceTimezone();
    if (timezone === null) return; // 探测失败不推：内核保持无环境事实，不写错误时区
    const response = await this.request("/v1/device/environment", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "x-uwork-kernel-ticket": this.ticket(this.activeAccount ?? "healthcheck"),
      },
      body: JSON.stringify({ timezone }),
    });
    if (!response.ok) throw new Error(`内核环境状态推送失败（${response.status}）`);
  }

  /** 停止并等待被监管进程退出（§3.2：切号前完全停止旧运行时）。 */
  async stop(): Promise<void> {
    return this.enqueue(() => this.stopLocked());
  }

  private async stopLocked(): Promise<void> {
    if (this.child !== null) {
      this.intentionalStop = true;
      const child = this.child;
      const accountId = this.activeAccount;
      this.signalGroup("SIGTERM");
      const deadline = Date.now() + 10_000;
      while (child.exitCode === null && Date.now() < deadline) {
        await sleep(100);
      }
      if (child.exitCode === null) this.signalGroup("SIGKILL");
      if (this.exitWait !== null) await this.exitWait;
      mainLog("INFO", "main", "kernel.stop", accountKeyField(accountId));
    }
    this.child = null;
    this.port = null;
    this.exitWait = null;
    this.activeAccount = null;
  }

  /** 杀整个进程组：uv 与 python 孙进程同组回收（单杀 uv 会留下孙进程孤儿）。 */
  private signalGroup(signal: NodeJS.Signals): void {
    const child = this.child;
    if (child === null) return;
    try {
      if (process.platform !== "win32" && child.pid !== undefined) {
        process.kill(-child.pid, signal);
        return;
      }
    } catch {
      // 组已退出：回落单进程信号
    }
    try {
      child.kill(signal);
    } catch {
      // 进程已退出
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
