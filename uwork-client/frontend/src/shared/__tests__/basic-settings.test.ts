import { describe, expect, it } from "vitest";
import {
  buildEffectiveShortcuts,
  eventMatchesCombo,
  findShortcutConflicts,
  isReservedKeyCombo,
  isValidKeyCombo,
  isWithinDndWindow,
  parseKeyCombo,
  platformKey,
  sanitizeNotificationTypes,
  validateShortcutOverrides,
} from "../basic-settings";

describe("快捷键规范键解析", () => {
  it("解析修饰键与主键；非法输入返回 null", () => {
    expect(parseKeyCombo("Mod+Shift+K")).toEqual({ modifiers: ["Mod", "Shift"], key: "K" });
    expect(parseKeyCombo("Alt+Left")).toEqual({ modifiers: ["Alt"], key: "ArrowLeft" });
    expect(parseKeyCombo("Mod+,")).toEqual({ modifiers: ["Mod"], key: "," });
    expect(parseKeyCombo("")).toBeNull();
    expect(parseKeyCombo("Mod+")).toBeNull();
    expect(parseKeyCombo(42)).toBeNull();
  });

  it("Mod 按平台展开（macOS＝Meta，其余＝Control）", () => {
    expect(platformKey("Mod+N", "darwin")).toBe("Meta+N");
    expect(platformKey("Mod+N", "win32")).toBe("Control+N");
  });

  it("事件匹配要求修饰键完全相等（不多不少）", () => {
    const base = { key: "k", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(eventMatchesCombo({ ...base, metaKey: true }, "Mod+K", "darwin")).toBe(true);
    expect(eventMatchesCombo({ ...base, metaKey: true, shiftKey: true }, "Mod+K", "darwin")).toBe(false);
    expect(eventMatchesCombo({ ...base, ctrlKey: true }, "Mod+K", "darwin")).toBe(false);
    expect(eventMatchesCombo({ ...base }, "Mod+K", "win32")).toBe(false);
  });

  it("保留键判定按平台展开，且不含应用自身默认键", () => {
    expect(isReservedKeyCombo("Mod+Q", "darwin")).toBe(true);
    expect(isReservedKeyCombo("Mod+C", "win32")).toBe(true);
    expect(isReservedKeyCombo("Mod+S", "darwin")).toBe(false);
    expect(isReservedKeyCombo("Alt+Left", "darwin")).toBe(false);
  });
});

describe("快捷键最终生效表与冲突", () => {
  it("缺省取注册表默认键；override 覆盖；null 禁用该键位", () => {
    const table = buildEffectiveShortcuts({ "task.new": "Mod+Shift+T", "task.select.1": null }, "darwin");
    const taskNew = table.find((item) => item.id === "task.new");
    const taskSelect = table.find((item) => item.id === "task.select.1");
    expect(taskNew?.keys).toBe("Mod+Shift+T");
    expect(taskNew?.customized).toBe(true);
    expect(taskSelect?.keys).toBeNull();
    expect(taskSelect?.enabled).toBe(false);
  });

  it("默认表无冲突；两个命令占同一键位时报冲突", () => {
    expect(findShortcutConflicts({}, "darwin")).toEqual([]);
    const conflicts = findShortcutConflicts({ "settings.open": "Mod+N" }, "darwin");
    expect(conflicts).toHaveLength(1);
    // 冲突命令按注册表顺序列出（同一键位先到先得）
    expect(conflicts[0]?.commandIds).toEqual(["settings.open", "task.new"]);
  });

  it("override 值域校验：未知命令与非法键串拒收，null 允许", () => {
    expect(validateShortcutOverrides({ "task.new": "Mod+T" }).ok).toBe(true);
    expect(validateShortcutOverrides({ "task.new": null }).ok).toBe(true);
    expect(validateShortcutOverrides({ "no.such.command": "Mod+T" }).ok).toBe(false);
    expect(validateShortcutOverrides({ "task.new": "Mod+" }).ok).toBe(false);
    expect(validateShortcutOverrides("nope").ok).toBe(false);
  });

  it("键串合法性守卫与通知类型过滤", () => {
    expect(isValidKeyCombo("Mod+Shift+K")).toBe(true);
    expect(isValidKeyCombo("Shift+")).toBe(false);
    expect(sanitizeNotificationTypes(["task_completed", "nope"])).toEqual(["task_completed"]);
  });
});

describe("免打扰时段（半开区间，跨午夜）", () => {
  it("命中区间内、跨午夜与区间外", () => {
    const at = (hour: number, minute = 0) => new Date(2026, 0, 1, hour, minute);
    expect(isWithinDndWindow({ start: "22:00", end: "08:00" }, at(23))).toBe(true);
    expect(isWithinDndWindow({ start: "22:00", end: "08:00" }, at(7, 30))).toBe(true);
    expect(isWithinDndWindow({ start: "22:00", end: "08:00" }, at(12))).toBe(false);
    expect(isWithinDndWindow({ start: "09:00", end: "18:00" }, at(10))).toBe(true);
    expect(isWithinDndWindow({ start: "09:00", end: "18:00" }, at(19))).toBe(false);
    expect(isWithinDndWindow(null, at(10))).toBe(false);
  });

  it("非法时段不命中（不静默放宽）", () => {
    const at = new Date(2026, 0, 1, 10);
    expect(isWithinDndWindow({ start: "bad", end: "08:00" }, at)).toBe(false);
  });
});
