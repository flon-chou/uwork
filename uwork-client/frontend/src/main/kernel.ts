import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { dataRoot } from "./paths";

const clientRoot = path.resolve(__dirname, "..", "..");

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
  private port: number | null = null;
  private readonly secret: Buffer = randomBytes(32);

  ticket(accountId: string, ttlSeconds = 300): string {
    return signTicket(this.secret, accountId, ttlSeconds);
  }

  /** 内核本地请求通道（renderer 经 IPC 汇入；auth 面免票据）。 */
  async request(path: string, init?: RequestInit): Promise<Response> {
    if (this.port === null) throw new Error("内核未启动");
    return fetch(`http://127.0.0.1:${this.port}${path}`, init);
  }

  async start(): Promise<number> {
    const port = 18100 + Math.floor(Math.random() * 800);
    const kernelProject = path.resolve(clientRoot, "..", "backend");
    const root = dataRoot();
    mkdirSync(root, { recursive: true });
    this.child = spawn(
      "uv",
      [
        "run",
        "--project",
        kernelProject,
        "python",
        "-m",
        "uwork_kernel.app",
        "--port",
        String(port),
      ],
      {
        stdio: "ignore",
        env: {
          ...process.env,
          UWORK_KERNEL_SECRET: this.secret.toString("base64"),
          UWORK_DATA_ROOT: root,
        },
      }
    );
    this.port = port;
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await this.healthy(port)) return port;
      await sleep(300);
    }
    throw new Error("内核服务 60s 内未就绪");
  }

  private async healthy(port: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "x-uwork-kernel-ticket": this.ticket("healthcheckk") },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    this.child?.kill();
    this.child = null;
    this.port = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
