import type { App } from "electron";
import { describe, expect, it, vi } from "vitest";
import { configureAppIdentity } from "../app-identity";

describe("应用身份", () => {
  it("固定 canonical userData 且不使用默认 Electron 目录", () => {
    const calls: string[] = [];
    const app = {
      setName: vi.fn((name: string) => { calls.push(`name:${name}`); }),
      getPath: vi.fn(() => "/platform/appData"),
      setPath: vi.fn((key: string, value: string) => { calls.push(`${key}:${value}`); }),
    } as unknown as App;

    configureAppIdentity(app);

    expect(calls).toEqual([
      "name:uwork-client",
      "userData:/platform/appData/uwork-client",
    ]);
  });
});
