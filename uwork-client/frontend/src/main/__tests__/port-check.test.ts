import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { isPortFree } from "../port-check";

describe("isPortFree", () => {
  it("空闲端口返回 true", async () => {
    // 先占后放，取一个确定空闲的端口
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    expect(await isPortFree(port)).toBe(true);
  });

  it("被占用端口返回 false", async () => {
    const occupier = createServer();
    await new Promise<void>((resolve) => occupier.listen(0, "127.0.0.1", resolve));
    const port = (occupier.address() as { port: number }).port;
    try {
      expect(await isPortFree(port)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => occupier.close(() => resolve()));
    }
  });
});