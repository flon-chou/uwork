// T-d07（US-CLI-70 主题库）：settings.device.json 载体 schema v2——读写、v1 迁移、
// schema 版本化、损坏回退默认。settings.ts 为纯 node 逻辑（零 electron 导入），
// dataRoot 以参数注入，可在 jsdom/Node 直测。
// 迁移纪律：v1 旧 mode 映射为 v2 selection；旧 theme 字段只忽略（解构读取，
// 生产源码禁字面量 appearance.theme——scripts/client-retirement-check.mjs）。

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE_SELECTION } from "../../shared/appearance";
import { loadDeviceSettings, saveDeviceSettings } from "../settings";

let dir: string | null = null;

function tempRoot(): string {
  dir = mkdtempSync(path.join(tmpdir(), "uwork-settings-"));
  return dir;
}

afterEach(() => {
  if (dir !== null) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("settings.device.json schema v2（US-CLI-70）", () => {
  it("默认值：无文件时返回默认（appearance.selection=system），不报错", () => {
    const root = tempRoot();
    const { settings, recovered } = loadDeviceSettings(root);
    expect(settings.schema_version).toBe(2);
    expect(settings.appearance.selection).toBe(DEFAULT_APPEARANCE_SELECTION);
    expect(settings.appearance.selection).toBe("system");
    expect(recovered).toBe(false);
  });

  it("v2 读写往返：壁纸主题选择也持久化", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { appearance: { selection: "dark" } });
    saveDeviceSettings(root, { appearance: { selection: "forest-mist" } });
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.appearance.selection).toBe("forest-mist");
    const raw = JSON.parse(readFileSync(path.join(root, "settings.device.json"), "utf8"));
    expect(raw.schema_version).toBe(2);
    expect(raw.appearance).toEqual({ selection: "forest-mist", font_size: "standard" });
  });

  it("对话展示偏好：默认关闭，读写往返且非法值拒写/回落默认", () => {
    const root = tempRoot();
    expect(loadDeviceSettings(root).settings.chat?.expand_running_detail).toBe(false);
    saveDeviceSettings(root, { chat: { expand_running_detail: true } });
    expect(loadDeviceSettings(root).settings.chat?.expand_running_detail).toBe(true);
    expect(() => saveDeviceSettings(root, { chat: { expand_running_detail: "yes" as unknown as boolean } })).toThrow();
    // 非法存量值读取回落默认（不牵连其他键域）
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 2, appearance: { selection: "dark", font_size: "standard" }, chat: { expand_running_detail: "yes" } }),
      "utf8",
    );
    const loaded = loadDeviceSettings(root);
    expect(loaded.recovered).toBe(false);
    expect(loaded.settings.chat?.expand_running_detail).toBe(false);
    expect(loaded.settings.appearance.selection).toBe("dark");
  });

  it("文件损坏（非法 JSON）回退默认并标记 recovered", () => {
    const root = tempRoot();
    writeFileSync(path.join(root, "settings.device.json"), "{not-json", "utf8");
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(true);
    expect(settings.appearance.selection).toBe("system");
  });

  it("未来/未知 schema 版本不误读（回退默认）", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 99, appearance: { selection: "dark" } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(true);
    expect(settings.appearance.selection).toBe("system");
  });

  it("v1 迁移：旧 mode 映射为 v2 selection（dark→dark）", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 1, appearance: { mode: "dark" }, sidebar: { collapsed: true } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.schema_version).toBe(2);
    expect(settings.appearance.selection).toBe("dark");
    expect(settings.sidebar?.collapsed).toBe(true);
  });

  it("v1 迁移：旧 system 跟随档保持 system", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 1, appearance: { mode: "system" } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.appearance.selection).toBe("system");
  });

  it("v1 迁移：旧 theme 字段解构后只忽略，不恢复、不形成第二外观轴", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 1, appearance: { mode: "dark", theme: "dai" } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(false);
    expect(settings.appearance).toEqual({ selection: "dark", font_size: "standard" });
    expect(Object.keys(settings.appearance)).toEqual(["selection", "font_size"]);
  });

  it("v1 迁移：mode 缺失或非法回退默认并标记 recovered", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 1, appearance: { mode: "neon-glass" } }),
      "utf8",
    );
    expect(loadDeviceSettings(root).recovered).toBe(true);
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 1, appearance: {} }),
      "utf8",
    );
    const second = loadDeviceSettings(root);
    expect(second.recovered).toBe(true);
    expect(second.settings.appearance.selection).toBe("system");
  });

  it("v2 非法 selection 读取回退 system 并标记 recovered", () => {
    const root = tempRoot();
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 2, appearance: { selection: "cyber-neon" } }),
      "utf8",
    );
    const { settings, recovered } = loadDeviceSettings(root);
    expect(recovered).toBe(true);
    expect(settings.appearance.selection).toBe("system");
  });

  it("非法 selection 拒绝写入（抛错且不落盘）", () => {
    const root = tempRoot();
    expect(() =>
      saveDeviceSettings(root, { appearance: { selection: "neon-glass" as never } }),
    ).toThrow();
    // 未落盘：仍为默认
    expect(loadDeviceSettings(root).settings.appearance.selection).toBe("system");
    expect(existsSync(path.join(root, "settings.device.json"))).toBe(false);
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

  it("非法账号模型映射忽略，不影响其他设备键（v2 载体）", () => {
    const root = tempRoot();
    writeFileSync(path.join(root, "settings.device.json"), JSON.stringify({
      schema_version: 2,
      appearance: { selection: "dark" },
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
      schema_version: 2, appearance: { selection: "dark" }, auth: { last_account_email: 7 },
    }), "utf8");
    expect(loadDeviceSettings(root).settings.auth?.last_account_email).toBeUndefined();
  });

  it("侧栏折叠位按设备持久化", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { sidebar: { collapsed: true } });
    expect(loadDeviceSettings(root).settings.sidebar?.collapsed).toBe(true);
    saveDeviceSettings(root, { sidebar: { collapsed: false } });
    expect(loadDeviceSettings(root).settings.sidebar?.collapsed).toBe(false);
  });

  it("已退役的迁移引导键域不再读写", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { composer: { last_model_id: { "account-b": "model-b" } } });
    const { settings } = loadDeviceSettings(root);
    expect(settings).not.toHaveProperty("migration");
    expect(settings.composer?.last_model_id).toEqual({ "account-b": "model-b" });
  });

  it("部分更新合并写回（保留其他键域）", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { appearance: { selection: "light" } });
    saveDeviceSettings(root, { notifications: { enabled_types: ["capability_update"] } });
    const raw = JSON.parse(readFileSync(path.join(root, "settings.device.json"), "utf8"));
    expect(raw.appearance.selection).toBe("light");
    expect(raw.notifications.enabled_types).toEqual(["capability_update"]);
  });

  it("字体大小（六轮反馈）：读写往返、非法值读取回退标准档、非法值拒写", () => {
    const root = tempRoot();
    saveDeviceSettings(root, { appearance: { font_size: "large" } });
    expect(loadDeviceSettings(root).settings.appearance.font_size).toBe("large");
    writeFileSync(
      path.join(root, "settings.device.json"),
      JSON.stringify({ schema_version: 2, appearance: { selection: "dark", font_size: "huge" } }),
      "utf8",
    );
    const fallback = loadDeviceSettings(root);
    expect(fallback.recovered).toBe(false);
    expect(fallback.settings.appearance.font_size).toBe("standard");
    expect(() =>
      saveDeviceSettings(root, { appearance: { font_size: "huge" as never } }),
    ).toThrow();
  });
});
