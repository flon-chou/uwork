import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let userData = "";
let documents = "";

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name === "userData") return userData;
      if (name === "documents") return documents;
      return tmpdir();
    },
  },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openPath: vi.fn(async () => "") },
}));

import { readStorageView, validateBasePath } from "../storage-settings";

let root = "";

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "uwork-storage-"));
  userData = path.join(root, "userData");
  documents = path.join(root, "Documents");
  mkdirSync(userData, { recursive: true });
  mkdirSync(documents, { recursive: true });
  process.env.UWORK_DATA_ROOT = path.join(root, "data");
  mkdirSync(process.env.UWORK_DATA_ROOT, { recursive: true });
});

afterEach(() => {
  delete process.env.UWORK_DATA_ROOT;
  rmSync(root, { recursive: true, force: true });
});

describe("存储路径安全预检", () => {
  it("合法用户目录通过", () => {
    const target = path.join(root, "tasks");
    mkdirSync(target);
    expect(validateBasePath(target)).toBe(path.resolve(target));
  });

  it("系统目录树、数据根内部与符号链接逃逸均拒绝", () => {
    expect(() => validateBasePath("/etc")).toThrow(/系统目录/);
    expect(() => validateBasePath(path.join(process.env.UWORK_DATA_ROOT!, "cache", "x"))).toThrow(/应用数据目录/);
    const escape = path.join(root, "escape");
    symlinkSync("/etc", escape);
    expect(() => validateBasePath(escape)).toThrow(/系统目录/);
  });

  it("文件或不可读写目录拒绝", () => {
    const file = path.join(root, "not-dir");
    writeFileSync(file, "x");
    expect(() => validateBasePath(file)).toThrow(/目录/);
    const readOnly = path.join(root, "read-only");
    mkdirSync(readOnly);
    chmodSync(readOnly, 0o500);
    try {
      expect(() => validateBasePath(readOnly)).toThrow(/不可读写/);
    } finally {
      chmodSync(readOnly, 0o700);
    }
  });

  it("macOS 系统挂载卷保守拒绝", () => {
    if (process.platform !== "darwin") return;
    mkdirSync("/Volumes", { recursive: true });
    expect(() => validateBasePath("/Volumes")).toThrow(/挂载卷/);
  });

  it("配置损坏时不偷偷回默认：保留损坏标记与抢救路径", () => {
    const dataRoot = process.env.UWORK_DATA_ROOT!;
    writeFileSync(path.join(dataRoot, "settings.device.json"), "{broken", "utf8");
    const view = readStorageView();
    expect(view.config_corrupt).toBe(true);
    expect(view.default_base_path).toBe("");
    expect(view.is_default).toBe(false);
    // 原文含可抢救绝对路径时只保留抢救值
    const salvaged = path.join(root, "saved");
    writeFileSync(path.join(dataRoot, "settings.device.json"),
      `{"storage":{"default_base_path":"${salvaged}"`, "utf8");
    const recovered = readStorageView();
    expect(recovered.config_corrupt).toBe(true);
    expect(recovered.default_base_path).toBe(salvaged);
    expect(recovered.recovered_storage_path).toBe(salvaged);
  });
});
