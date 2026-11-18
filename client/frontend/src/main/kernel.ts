import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

const clientRoot = path.resolve(__dirname, "..", "..");

export class KernelSupervisor {
  private child: ChildProcess | null = null;

  async start(): Promise<number> {
    const port = 18100 + Math.floor(Math.random() * 800);
    const kernelProject = path.resolve(clientRoot, "..", "backend");
    const dataRoot = path.join(clientRoot, ".emptyrun");
    mkdirSync(dataRoot, { recursive: true });
    this.child = spawn(
      "uv",
      [
        "run",
        "--project",
        kernelProject,
        "python",
        "-m",
        "uwork_kernel.emptyrun",
        "--port",
        String(port),
        "--data-root",
        dataRoot,
      ],
      { stdio: "ignore" }
    );
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await this.healthy(port)) return port;
      await sleep(300);
    }
    throw new Error("内核空跑服务 60s 内未就绪");
  }

  private async healthy(port: number): Promise<boolean> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        headers: { "x-user-id": "emptyrun-account" },
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async stop(): Promise<void> {
    this.child?.kill();
    this.child = null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
