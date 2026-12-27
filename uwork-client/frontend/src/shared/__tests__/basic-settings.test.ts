import { describe, expect, it } from "vitest";
import {
  SHORTCUT_COMMANDS,
  buildEffectiveShortcuts,
  commandDefaultKeys,
  eventMatchesCombo,
  findShortcutConflicts,
  isReservedKeyCombo,
  isValidKeyCombo,
  isWithinDndWindow,
  keyComboDisplayParts,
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

  it("展示分段按平台映射：macOS 用符号，Windows 用文字键名与方向箭头", () => {
    expect(keyComboDisplayParts("Mod+,", "darwin")).toEqual(["⌘", ","]);
    expect(keyComboDisplayParts("Mod+B", "darwin")).toEqual(["⌘", "B"]);
    expect(keyComboDisplayParts("Alt+Left", "darwin")).toEqual(["⌥", "←"]);
    expect(keyComboDisplayParts("Mod+Shift+K", "darwin")).toEqual(["⌘", "⇧", "K"]);
    expect(keyComboDisplayParts("Mod+,", "win32")).toEqual(["Ctrl", ","]);
    expect(keyComboDisplayParts("Alt+Left", "win32")).toEqual(["Alt", "←"]);
    expect(keyComboDisplayParts("Alt+Right", "win32")).toEqual(["Alt", "→"]);
    expect(keyComboDisplayParts("Mod+Shift+K", "win32")).toEqual(["Ctrl", "Shift", "K"]);
    // 录入事件记录的 Meta/Ctrl 与默认键 Mod 归一后展示一致
    expect(keyComboDisplayParts("Meta+B", "darwin")).toEqual(["⌘", "B"]);
    expect(keyComboDisplayParts("Control+B", "win32")).toEqual(["Ctrl", "B"]);
    expect(keyComboDisplayParts("", "darwin")).toEqual([""]);
  });

  it("注册表默认键按平台解析：macOS 返回/前进为 Mod+[/Mod+]，其余平台为 Alt+Left/Alt+Right", () => {
    const back = SHORTCUT_COMMANDS.find((command) => command.id === "navigation.back");
    const forward = SHORTCUT_COMMANDS.find((command) => command.id === "navigation.forward");
    const taskNew = SHORTCUT_COMMANDS.find((command) => command.id === "task.new");
    if (back === undefined || forward === undefined || taskNew === undefined) {
      throw new Error("注册表缺少导航或新建命令");
    }
    expect(commandDefaultKeys(back, "darwin")).toBe("Mod+[");
    expect(commandDefaultKeys(back, "win32")).toBe("Alt+Left");
    expect(commandDefaultKeys(forward, "darwin")).toBe("Mod+]");
    expect(commandDefaultKeys(forward, "win32")).toBe("Alt+Right");
    expect(commandDefaultKeys(taskNew, "darwin")).toBe("Mod+N");
    expect(commandDefaultKeys(taskNew, "win32")).toBe("Mod+N");
    const macBack = buildEffectiveShortcuts({}, "darwin").find((item) => item.id === "navigation.back");
    expect(macBack?.defaultKeys).toBe("Mod+[");
    expect(macBack?.keys).toBe("Mod+[");
  });

  it("补齐主导航、模型菜单与工作面命令，两平台默认键无冲突", () => {
    const ids = SHORTCUT_COMMANDS.map((command) => command.id);
    for (const id of [
      "navigation.next", "navigation.goto.1", "navigation.goto.2", "navigation.goto.3",
      "model.picker", "workspace.home", "workspace.browser", "workspace.fullscreen",
    ]) {
      expect(ids).toContain(id);
    }
    expect(findShortcutConflicts({}, "darwin")).toEqual([]);
    expect(findShortcutConflicts({}, "win32")).toEqual([]);
    const winDefaults = new Map(
      buildEffectiveShortcuts({}, "win32").map((item) => [item.id, item.defaultKeys]),
    );
    expect(winDefaults.get("navigation.next")).toBe("Ctrl+Tab");
    expect(winDefaults.get("navigation.goto.1")).toBe("Ctrl+1");
    expect(winDefaults.get("model.picker")).toBe("Mod+I");
    expect(winDefaults.get("workspace.toggle")).toBe("Mod+Shift+B");
    expect(winDefaults.get("workspace.home")).toBe("Mod+Alt+E");
    expect(winDefaults.get("workspace.browser")).toBe("Mod+Alt+T");
    expect(winDefaults.get("workspace.fullscreen")).toBe("Mod+Alt+F");
  });

  it("主键优先按物理键位匹配：macOS Option 组合的变换字符不影响命中", () => {
    const base = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    // Option+1 → event.key=¡；Cmd+Option+E → 死键；Cmd+Option+T → †；Cmd+Option+F → ƒ
    expect(eventMatchesCombo({ ...base, key: "¡", code: "Digit1", altKey: true }, "Alt+1", "darwin")).toBe(true);
    expect(eventMatchesCombo(
      { ...base, key: "Dead", code: "KeyE", altKey: true, metaKey: true }, "Mod+Alt+E", "darwin",
    )).toBe(true);
    expect(eventMatchesCombo(
      { ...base, key: "†", code: "KeyT", altKey: true, metaKey: true }, "Mod+Alt+T", "darwin",
    )).toBe(true);
    expect(eventMatchesCombo(
      { ...base, key: "ƒ", code: "KeyF", altKey: true, metaKey: true }, "Mod+Alt+F", "darwin",
    )).toBe(true);
    expect(eventMatchesCombo(
      { ...base, key: " ", code: "Space", metaKey: true }, "Mod+Space", "darwin",
    )).toBe(true);
    // 无 code 的合成事件与未映射 code 仍回落 event.key
    expect(eventMatchesCombo({ ...base, key: "k", metaKey: true }, "Mod+K", "darwin")).toBe(true);
    expect(eventMatchesCombo(
      { ...base, key: "1", code: "F1", altKey: true }, "Alt+1", "darwin",
    )).toBe(true);
  });

  it("修饰键按规范顺序归一：录入顺序不同不影响展示与冲突判定", () => {
    expect(parseKeyCombo("Alt+Meta+E")).toEqual({ modifiers: ["Mod", "Alt"], key: "E" });
    expect(platformKey("Alt+Meta+E", "darwin")).toBe(platformKey("Mod+Alt+E", "darwin"));
    expect(keyComboDisplayParts("Alt+Meta+E", "darwin")).toEqual(["⌘", "⌥", "E"]);
    const conflicts = findShortcutConflicts({ "settings.open": "Alt+Mod+E" }, "darwin");
    expect(conflicts).toHaveLength(1);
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
