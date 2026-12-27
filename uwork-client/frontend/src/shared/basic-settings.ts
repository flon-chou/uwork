/**
 * 基础设置共享契约（US-CLI-52/55/57/201/202；2026-12 基础设置补齐轮）：
 * 关闭行为、发送方式、通知类型与免打扰时段、快捷键命令注册表与键串解析。
 *
 * 主进程与渲染层共用同一份定义——命令清单、默认键、保留键与冲突判定只有这一处，
 * 禁在页面或主进程各写一套（§11.18.3）。纯类型与纯函数：禁导入 React、Electron、
 * CSS 或图片资产。
 */

export const CLOSE_ACTIONS = ["background", "quit"] as const;
export type CloseAction = typeof CLOSE_ACTIONS[number];
export const DEFAULT_CLOSE_ACTION: CloseAction = "background";

export const SEND_MODES = ["enter", "modifier_enter"] as const;
export type SendMode = typeof SEND_MODES[number];
export const DEFAULT_SEND_MODE: SendMode = "enter";

export const NOTIFICATION_TYPES = [
  "task_completed",
  "task_failed",
  "capability_update",
  "expert_changed",
  "billing",
] as const;
export type NotificationType = typeof NOTIFICATION_TYPES[number];

export interface DndWindow {
  /** HH:mm（24 小时制，本机本地时区） */
  start: string;
  end: string;
}

export type ShortcutOverrides = Record<string, string | null>;

/** 快捷键作用域：global＝应用主文档；editor＝编辑器（Monaco）内。 */
export type ShortcutScope = "global" | "editor";

export interface ShortcutCommand {
  readonly id: string;
  readonly label: string;
  readonly scope: ShortcutScope;
  /** 非 macOS 默认键；未声明 macDefaultKeys 时 macOS 也沿用 */
  readonly defaultKeys: string;
  /** macOS 专属默认键（缺省沿用 defaultKeys） */
  readonly macDefaultKeys?: string;
}

/** 命令注册表：唯一生效表（§11.18.3）。新增命令先在此登记。 */
export const SHORTCUT_COMMANDS: readonly ShortcutCommand[] = [
  { id: "settings.open", label: "打开设置", scope: "global", defaultKeys: "Mod+," },
  { id: "navigation.back", label: "后退", scope: "global", defaultKeys: "Alt+Left", macDefaultKeys: "Mod+[" },
  { id: "navigation.forward", label: "前进", scope: "global", defaultKeys: "Alt+Right", macDefaultKeys: "Mod+]" },
  { id: "navigation.next", label: "切换到下一个导航入口", scope: "global", defaultKeys: "Ctrl+Tab" },
  { id: "navigation.goto.1", label: "打开专家", scope: "global", defaultKeys: "Ctrl+1" },
  { id: "navigation.goto.2", label: "打开能力市场", scope: "global", defaultKeys: "Ctrl+2" },
  { id: "navigation.goto.3", label: "打开知识库", scope: "global", defaultKeys: "Ctrl+3" },
  { id: "sidebar.toggle", label: "折叠/展开侧栏", scope: "global", defaultKeys: "Mod+B" },
  { id: "task.new", label: "新建任务", scope: "global", defaultKeys: "Mod+N" },
  { id: "composer.focus", label: "聚焦发送框", scope: "global", defaultKeys: "Mod+L" },
  { id: "model.picker", label: "切换模型", scope: "global", defaultKeys: "Mod+I" },
  { id: "workspace.toggle", label: "展开/收起工作区", scope: "global", defaultKeys: "Mod+Shift+B" },
  { id: "workspace.home", label: "打开工作区文件", scope: "global", defaultKeys: "Mod+Alt+E" },
  { id: "workspace.browser", label: "打开内置浏览器", scope: "global", defaultKeys: "Mod+Alt+T" },
  { id: "workspace.fullscreen", label: "全屏显示或退出工作区", scope: "global", defaultKeys: "Mod+Alt+F" },
  { id: "task.select.1", label: "切换到第 1 个任务", scope: "global", defaultKeys: "Alt+1" },
  { id: "task.select.2", label: "切换到第 2 个任务", scope: "global", defaultKeys: "Alt+2" },
  { id: "task.select.3", label: "切换到第 3 个任务", scope: "global", defaultKeys: "Alt+3" },
  { id: "task.select.4", label: "切换到第 4 个任务", scope: "global", defaultKeys: "Alt+4" },
  { id: "task.select.5", label: "切换到第 5 个任务", scope: "global", defaultKeys: "Alt+5" },
  { id: "task.select.6", label: "切换到第 6 个任务", scope: "global", defaultKeys: "Alt+6" },
  { id: "task.select.7", label: "切换到第 7 个任务", scope: "global", defaultKeys: "Alt+7" },
  { id: "task.select.8", label: "切换到第 8 个任务", scope: "global", defaultKeys: "Alt+8" },
  { id: "task.select.9", label: "切换到第 9 个任务", scope: "global", defaultKeys: "Alt+9" },
  { id: "file.save", label: "保存文件", scope: "editor", defaultKeys: "Mod+S" },
] as const;

export const SHORTCUT_COMMAND_IDS: readonly string[] = SHORTCUT_COMMANDS.map((c) => c.id);

/** 键名别名：统一到 DOM `KeyboardEvent.code`/`key` 口径。 */
const KEY_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  enter: "Enter",
  return: "Enter",
  space: "Space",
  spacebar: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  backquote: "`",
  bracketleft: "[",
  bracketright: "]",
  minus: "-",
  equal: "=",
};

const MODIFIER_ALIASES: Record<string, string> = {
  mod: "Mod",
  cmd: "Mod",
  command: "Mod",
  meta: "Mod",
  ctrl: "Control",
  control: "Control",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
};

/** 修饰键规范顺序（录入顺序不同也归一到同一键串，避免展示/冲突比对因顺序而漏判）。 */
const MODIFIER_ORDER: Record<string, number> = { Mod: 0, Control: 1, Alt: 2, Shift: 3 };

/**
 * 保留键：原生退出/关闭与标准编辑组合（§11.18.3）。
 *
 * 不含本产品自身已登记的默认键（Mod+S 保存文件、Alt+Left/Right 导航）——
 * 保留键只挡「与系统/编辑语义冲突」的组合，不挡应用自己的命令默认值。
 */
export const RESERVED_KEY_COMBOS: readonly string[] = [
  "Mod+Q",
  "Mod+W",
  "Mod+Shift+W",
  "Ctrl+Q",
  "Ctrl+W",
  "Alt+F4",
  "Mod+C",
  "Mod+V",
  "Mod+X",
  "Mod+Z",
  "Mod+Shift+Z",
  "Mod+Y",
  "Mod+A",
  "Mod+F",
  "Mod+P",
];

export interface ParsedKeyCombo {
  /** 归一后的修饰键集合（Mod 保留为 Mod，解析时按平台展开） */
  modifiers: string[];
  key: string;
}

/** 解析键串：形如 `Mod+Shift+K`；非法返回 null（不抛错，调用方按无效处理）。 */
export function parseKeyCombo(raw: unknown): ParsedKeyCombo | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split("+").map((part) => part.trim()).filter((part) => part !== "");
  if (parts.length === 0) return null;
  const modifiers: string[] = [];
  let key = "";
  for (const part of parts) {
    const lower = part.toLowerCase();
    const modifier = MODIFIER_ALIASES[lower];
    if (modifier !== undefined) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    if (key !== "") return null;
    key = KEY_ALIASES[lower] ?? normalizeKeyName(part);
  }
  if (key === "") return null;
  modifiers.sort((left, right) => (MODIFIER_ORDER[left] ?? 9) - (MODIFIER_ORDER[right] ?? 9));
  return { modifiers, key };
}

/** 键名归一：单字母大写、多字符用别名表。 */
function normalizeKeyName(part: string): string {
  if (part.length === 1) return part.toUpperCase();
  return part;
}

/** 平台化：把 `Mod` 展开为实际修饰键名（macOS＝Meta，其余＝Control）。 */
export function resolveModifiers(
  combo: ParsedKeyCombo,
  platform: string,
): { modifiers: string[]; key: string } {
  const mac = platform === "darwin";
  const modifiers = combo.modifiers.map((modifier) => {
    if (modifier !== "Mod") return modifier;
    return mac ? "Meta" : "Control";
  });
  return { modifiers, key: combo.key };
}

/** 平台化后的归一键串（用于冲突比较与展示）。 */
export function platformKey(raw: string, platform: string): string | null {
  const parsed = parseKeyCombo(raw);
  if (parsed === null) return null;
  const resolved = resolveModifiers(parsed, platform);
  return [...resolved.modifiers, resolved.key].join("+");
}

/** 解析是否成功（校验面用）。 */
export function isValidKeyCombo(raw: unknown): boolean {
  return parseKeyCombo(raw) !== null;
}

/** 保留键判定：按平台展开后比较，`Mod` 与 Ctrl/Meta 视作同族。 */
export function isReservedKeyCombo(raw: string, platform: string): boolean {
  const normalized = platformKey(raw, platform);
  if (normalized === null) return false;
  const family = (value: string): string =>
    value.replace(/Meta|Control/g, "Mod");
  const target = family(normalized);
  return RESERVED_KEY_COMBOS.map((combo) => family(platformKey(combo, platform) ?? combo)).includes(target);
}

/** 展示层修饰键标签：macOS 用系统符号，Windows/Linux 用文字键名。 */
const MAC_MODIFIER_LABELS: Record<string, string> = {
  Mod: "⌘",
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
};

const DEFAULT_MODIFIER_LABELS: Record<string, string> = {
  Mod: "Ctrl",
  Control: "Ctrl",
  Alt: "Alt",
  Shift: "Shift",
};

const KEY_DISPLAY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/**
 * 快捷键展示分段：按平台把规范键串映射为键帽文字。
 * macOS 用 ⌘/⌃/⌥/⇧＋方向箭头，Windows/Linux 用 Ctrl/Alt/Shift/方向箭头。
 * 非法键串按 `+` 原样拆分（不让展示层抛错）。
 */
export function keyComboDisplayParts(raw: string, platform: string): string[] {
  const parsed = parseKeyCombo(raw);
  if (parsed === null) return raw.split("+");
  const labels = platform === "darwin" ? MAC_MODIFIER_LABELS : DEFAULT_MODIFIER_LABELS;
  return [
    ...parsed.modifiers.map((modifier) => labels[modifier] ?? modifier),
    KEY_DISPLAY_LABELS[parsed.key] ?? parsed.key,
  ];
}

/** 命令最终生效表条目。 */
export interface EffectiveShortcut {
  id: string;
  label: string;
  scope: ShortcutScope;
  defaultKeys: string;
  /** 最终生效键串；null 表示该命令被禁用（键位被清除） */
  keys: string | null;
  enabled: boolean;
  /** 是否被用户改过 */
  customized: boolean;
}

/** 命令在指定平台上的默认键串（有 macDefaultKeys 时 macOS 优先）。 */
export function commandDefaultKeys(command: ShortcutCommand, platform: string): string {
  if (platform === "darwin" && command.macDefaultKeys !== undefined) {
    return command.macDefaultKeys;
  }
  return command.defaultKeys;
}

/** 构造完整最终生效表（默认值＋override）。override 中 null 表示禁用该键位。 */
export function buildEffectiveShortcuts(
  overrides: ShortcutOverrides,
  platform: string,
): EffectiveShortcut[] {
  return SHORTCUT_COMMANDS.map((command) => {
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, command.id);
    const override = hasOverride ? overrides[command.id] : undefined;
    const defaultKeys = commandDefaultKeys(command, platform);
    const keys = hasOverride ? (override ?? null) : defaultKeys;
    return {
      id: command.id,
      label: command.label,
      scope: command.scope,
      defaultKeys,
      keys,
      enabled: keys !== null,
      customized: hasOverride,
    };
  });
}

export interface ShortcutConflict {
  /** 冲突的键串（平台化后） */
  keys: string;
  /** 占用该键串的命令 ID（按注册表顺序取首个） */
  commandIds: string[];
}

/**
 * 冲突判定：基于完整最终生效表，不只比较本次 override（§11.18.3）。
 * 被禁用（keys=null）的命令不参与冲突。
 */
export function findShortcutConflicts(
  overrides: ShortcutOverrides,
  platform: string,
): ShortcutConflict[] {
  const table = buildEffectiveShortcuts(overrides, platform);
  const byKeys = new Map<string, string[]>();
  for (const entry of table) {
    if (entry.keys === null) continue;
    const normalized = platformKey(entry.keys, platform);
    if (normalized === null) continue;
    const list = byKeys.get(normalized) ?? [];
    list.push(entry.id);
    byKeys.set(normalized, list);
  }
  const conflicts: ShortcutConflict[] = [];
  for (const [keys, commandIds] of byKeys) {
    if (commandIds.length > 1) conflicts.push({ keys, commandIds });
  }
  return conflicts;
}

/** override 值域校验：键必须是已登记命令 ID，值必须是合法键串或 null。 */
export function validateShortcutOverrides(
  overrides: unknown,
): { ok: true; value: ShortcutOverrides } | { ok: false; reason: string } {
  if (typeof overrides !== "object" || overrides === null || Array.isArray(overrides)) {
    return { ok: false, reason: "快捷键映射须为对象" };
  }
  const result: ShortcutOverrides = {};
  for (const [commandId, value] of Object.entries(overrides as Record<string, unknown>)) {
    if (!SHORTCUT_COMMAND_IDS.includes(commandId)) {
      return { ok: false, reason: `未知命令 ID：${commandId}` };
    }
    if (value === null) {
      result[commandId] = null;
      continue;
    }
    if (!isValidKeyCombo(value)) {
      return { ok: false, reason: `非法键位：${commandId} = ${String(value)}` };
    }
    result[commandId] = value as string;
  }
  return { ok: true, value: result };
}

/** macOS 判定（渲染层统一口径：与外壳的 isMacPlatform 一致）。 */
export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");
}

/** 键盘事件最小形状（主文档与测试共用）。 */
export interface ShortcutKeyEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** 物理键位 code → 规范主键名：规避 macOS Option 组合字符变换与 Shift 符号变换。 */
const EVENT_CODE_KEYS: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Tab: "Tab",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
};

/** 物理键位 code 归一为规范主键名；未知 code 返回 null（调用方回退 event.key）。 */
export function keyNameFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  return EVENT_CODE_KEYS[code] ?? null;
}

/** 键名归一比较：优先物理键位，其次事件 key（字母不分大小写）。 */
function sameKey(eventKey: string, comboKey: string, code?: string): boolean {
  const matches = (candidate: string): boolean => {
    if (candidate.length === 1 && comboKey.length === 1) {
      return candidate.toLowerCase() === comboKey.toLowerCase();
    }
    return candidate === comboKey;
  };
  if (code !== undefined) {
    const physical = keyNameFromCode(code);
    if (physical !== null && matches(physical)) return true;
  }
  return matches(eventKey);
}

/**
 * 事件与键串是否匹配（exact 修饰键）。
 *
 * 修饰键集合必须**完全相等**（不多不少），避免 `Mod+K` 误响应 `Mod+Shift+K`。
 * `Mod` 按平台展开（macOS＝Meta，其余＝Control）。
 */
export function eventMatchesCombo(
  event: ShortcutKeyEvent,
  combo: string,
  platform: string,
): boolean {
  const parsed = parseKeyCombo(combo);
  if (parsed === null) return false;
  const resolved = resolveModifiers(parsed, platform);
  const wantCtrl = resolved.modifiers.includes("Control");
  const wantMeta = resolved.modifiers.includes("Meta");
  const wantAlt = resolved.modifiers.includes("Alt");
  const wantShift = resolved.modifiers.includes("Shift");
  if (wantCtrl !== event.ctrlKey) return false;
  if (wantMeta !== event.metaKey) return false;
  if (wantAlt !== event.altKey) return false;
  if (wantShift !== event.shiftKey) return false;
  return sameKey(event.key, resolved.key, event.code);
}

/** 免打扰时段命中：半开区间 [start, end)；跨午夜（start > end）按跨日处理。 */
export function isWithinDndWindow(window: DndWindow | null, now: Date): boolean {
  if (window === null) return false;
  const start = parseClock(window.start);
  const end = parseClock(window.end);
  if (start === null || end === null) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (start === end) return false;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

/** HH:mm 解析；非法返回 null。 */
export function parseClock(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (match === null) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 免打扰时段值域校验。 */
export function isValidDndWindow(value: unknown): value is DndWindow | null {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const window = value as { start?: unknown; end?: unknown };
  return parseClock(window.start) !== null && parseClock(window.end) !== null;
}

/** 通知类型集合校验（过滤未知类型，不静默接受）。 */
export function sanitizeNotificationTypes(value: unknown): NotificationType[] {
  if (!Array.isArray(value)) return [...NOTIFICATION_TYPES];
  const set = new Set<string>(NOTIFICATION_TYPES);
  return value.filter((item): item is NotificationType => typeof item === "string" && set.has(item));
}
