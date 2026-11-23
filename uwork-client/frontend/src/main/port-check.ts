import { createServer } from "node:net";

/** 端口占用预检：试绑 127.0.0.1，能绑即空闲（绑后立即释放）。 */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => {
      probe.close(() => resolve(true));
    });
  });
}