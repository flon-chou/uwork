// T-d07（US-CLI-70）：settings.device.json 载体——读写、schema 版本化、损坏回退默认。
// settings.ts 为纯 node 逻辑（零 electron 导入），dataRoot 以参数注入，可在 jsdom/Node 直测。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE_MODE, loadDeviceSettings, saveDeviceSettings } from "../settings";

let dir: string | null = null;

function tempRoot(): string {
  dir = mkdtempSync(path.join(tmpdir(), "uwork-settings-"));
  return dir;
}

afterEach(() => {
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("settings.device.json（T-d07）", () => {
  it("默认值：无文件时返回默认（appearance.mode=system），不报错", () => {
    const root = tempRoot();
    const { settings, recovered } = loadDeviceSettings(root);
    expect(settings.schema_version).toBe(1);
    expect(settings.appearance.mode).toBe(DEFAULT_APPEARANCE_MODE);
    expect(settings.appearance.mode).toBe("system");
    expect(recovered).toBe(false);
  });

  it("写入后读回一致（持久化无需重启）", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { appearance: { mode: "dark" } });
    const { settings } = loadDeviceSettings(root);
    expect(settings.appearance.mode).toBe("dark");
  });

  it("文件损坏（非法 JSON）回退默认并标记 recovered", () => {
    const root = tempRoot();
    writeFileSync(path.join(root, "settings.device.json"), "{not-json", "utf8");
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(true);
    expect(settings.appearance.mode).toBe("system");
  });

  it("schema 版本不符回退默认（未来版本/未知版本不误读）", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 99, appearance: { mode: "dark" } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(true);
    expect(settings.appearance.mode).toBe("system");
  });

  it("非法 mode 值拒绝写入（仅 light/dark/system）", () => {
    const root = tempRoot();
    expect(() =>
      saveDeviceSettings(root, { appearance: { mode: "neon-glass" as never } }),
    ).toThrow();
    // 未落盘：仍为默认
    expect(loadDeviceSettings(root).settings.appearance.mode).toBe("system");
  });

  it("按账号记住上次模型，切账号互不串用", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { composer: { last_model_id: { "account-a": "model-a" } } });
    saveDeviceSettings(root, { composer: { last_model_id: { "account-b": "model-b" } } });
    const { settings } = loadDeviceSettings(root);
    expect(settings.composer?.last_model_id).toEqual({
      "account-a": "model-a", "account-b": "model-b",
    });
  });

  it("非法账号模型映射忽略，不影响其他设备键", () => {
    const root = tempRoot();
    writeFileSync(path.join(root, "settings.device.json"), JSON.stringify({
      schema_version: 1,
      appearance: { mode: "dark", theme: "legacy" },
      composer: { last_model_id: { "account-a": 7, "account-b": "model-b" } },
      sidebar: { collapsed: true },
    }), "utf8");
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.composer?.last_model_id).toEqual({ "account-b": "model-b" });
    expect(settings.sidebar?.collapsed).toBe(true);
  });

  it("记住的登录邮箱只存规范化邮箱，非法值忽略", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { auth: { last_account_email: "User@Example.com" } });
    expect(loadDeviceSettings(root).settings.auth?.last_account_email).toBe("user@example.com");
    writeFileSync(path.join(root, "settings.device.json"), JSON.stringify({
      schema_version: 1, appearance: { mode: "dark" }, auth: { last_account_email: 7 },
    }), "utf8");
    expect(loadDeviceSettings(root).settings.auth?.last_account_email).toBeUndefined();
  });

  it("存量 appearance.theme 只忽略，不报损坏也不形成第二外观轴", () => {
    const root = tempRoot();
    writeFileSync(path.join(root, "settings.device.json"), JSON.stringify({
      schema_version: 1, appearance: { mode: "dark", theme: "dai" },
    }), "utf8");
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.appearance).toEqual({ mode: "dark" });
  });

  it("侧栏折叠位按设备持久化", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { sidebar: { collapsed: true } });
    expect(loadDeviceSettings(root).settings.sidebar?.collapsed).toBe(true);
    saveDeviceSettings(root, { sidebar: { collapsed: false } });
    expect(loadDeviceSettings(root).settings.sidebar?.collapsed).toBe(false);
  });

  it("迁移引导跳过位按设备保存，切账号仍生效", () => {
    const root = tempRoot();
    expect(loadDeviceSettings(root).settings.migration?.hint_dismissed).not.toBe(true);
    saveDeviceSettings(root, { migration: { hint_dismissed: true } });
    saveDeviceSettings(root, { composer: { last_model_id: { "account-b": "model-b" } } });
    const { settings } = loadDeviceSettings(root);
    expect(settings.migration?.hint_dismissed).toBe(true);
    expect(settings.composer?.last_model_id).toEqual({ "account-b": "model-b" });
  });

  it("部分更新合并写回（保留其他键域）", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { appearance: { mode: "light" } });
    saveDeviceSettings(root, { notifications: { enabled_types: ["installer"] } });
    const raw = JSON.parse(readFileSync(path.join(root, "settings.device.json"), "utf8"));
    expect(raw.appearance.mode).toBe("light");
    expect(raw.notifications.enabled_types).toEqual(["installer"]);
  });
});
