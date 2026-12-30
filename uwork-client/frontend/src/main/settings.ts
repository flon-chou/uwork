/**
 * 设备级设置载体（§11.1/§1.3/§11.18）：settings.device.json 读写、schema 版本化、
 * 逐域校验、原子写入与损坏恢复。纯 node 逻辑（零 electron 导入，dataRoot 参数注入——主进程可测）。
 *
 * 键域：
 * - appearance.selection/font_size（US-CLI-70 主题库，schema v2）；
 * - composer.last_model_id/last_permission_mode、auth.last_account_email、sidebar.collapsed（既有）；
 * - tray.close_action/close_hint_seen（US-CLI-55，§11.18.1）；
 * - storage.default_base_path（US-CLI-201，§11.18.5）；
 * - shortcuts.overrides/send_mode（US-CLI-202，§11.18.3）；
 * - notifications.enabled/enabled_types/dnd_window（US-CLI-57，§11.18.4）；
 * - chat.expand_running_detail（执行时自动展开当前步骤详情；默认关闭）。
 *
 * 迁移（schema v2）：v1 文件读旧 mode 映射为 v2 selection；旧 theme 字段用解构读取后
 * 只忽略，不恢复、不迁移、不形成第二外观轴。退役项护栏（scripts/client-retirement-check.mjs）
 * 禁生产源码出现旧外观生效键字面量，故旧字段一律解构/计算属性读取。
 *
 * 写入规则（§11.18.1）：读当前值 → 校验最终值 → 写同目录临时文件 → 原子替换 → 发布成功值。
 * 同一配置域按字段合并，不用页面旧副本整包覆盖其他键域；写失败不更新运行值。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  DEFAULT_APPEARANCE_FONT_SIZE,
  DEFAULT_APPEARANCE_SELECTION,
  isAppearanceFontSize,
  isAppearanceSelection,
  type AppearanceFontSize,
  type AppearanceSelection,
} from "../shared/appearance";
import {
  CLOSE_ACTIONS,
  DEFAULT_CLOSE_ACTION,
  DEFAULT_SEND_MODE,
  NOTIFICATION_TYPES,
  SEND_MODES,
  isValidDndWindow,
  sanitizeNotificationTypes,
  validateShortcutOverrides,
  type CloseAction,
  type DndWindow,
  type NotificationType,
  type SendMode,
  type ShortcutOverrides,
} from "../shared/basic-settings";

export const SETTINGS_SCHEMA_VERSION = 2;
export const SETTINGS_FILE = "settings.device.json";

export type DeviceSettings = {
  schema_version: number;
  appearance: { selection: AppearanceSelection; font_size: AppearanceFontSize };
  composer?: {
    last_model_id?: Record<string, string>;
    /** 账号→最近一次权限档（2026-12-01 整改轮）：值域三档，发送框新建会话缺省沿用。 */
    last_permission_mode?: Record<string, string>;
  };
  auth?: { last_account_email?: string };
  sidebar?: { collapsed?: boolean };
  /** 关闭行为与首次提示（§11.18.1） */
  tray?: { close_action?: CloseAction; close_hint_seen?: boolean };
  /** 新任务默认目录（§11.18.5） */
  storage?: { default_base_path?: string };
  /** 快捷键 override 与发送方式（§11.18.3） */
  shortcuts?: { overrides?: ShortcutOverrides; send_mode?: SendMode };
  /** 通知开关、分类与免打扰（§11.18.4） */
  notifications?: { enabled?: boolean; enabled_types?: NotificationType[]; dnd_window?: DndWindow | null };
  /** 对话展示偏好（设备级）：执行时是否自动展开当前步骤详情 */
  chat?: { expand_running_detail?: boolean };
  /** 定时任务页设备开关（§11.18.1）：保持本机唤醒，默认开 */
  automation?: { keep_awake?: boolean };
} & Record<string, unknown>;

export interface LoadResult {
  settings: DeviceSettings;
  /** 损坏/版本不符已回退默认或迁移（调用方提示用户）。 */
  recovered: boolean;
  /** 配置文件存在但无法解析：原件保留，需要用户显式确认后才覆盖。 */
  corrupt?: boolean;
  /** 从损坏原文中抢救出的默认目录（§11.18.1：不吞掉已保存的存储目录）。 */
  recovered_storage_path?: string;
}

function defaults(): DeviceSettings {
  return {
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: {
      selection: DEFAULT_APPEARANCE_SELECTION,
      font_size: DEFAULT_APPEARANCE_FONT_SIZE,
    },
    tray: { close_action: DEFAULT_CLOSE_ACTION, close_hint_seen: false },
    shortcuts: { overrides: {}, send_mode: DEFAULT_SEND_MODE },
    notifications: { enabled: true, enabled_types: [...NOTIFICATION_TYPES], dnd_window: null },
    chat: { expand_running_detail: false },
    automation: { keep_awake: true },
  };
}

function settingsPath(dataRoot: string): string {
  return path.join(dataRoot, SETTINGS_FILE);
}

function modelMap(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "",
  ));
}

const PERMISSION_MODES = new Set(["default", "accept_edits", "bypass"]);

function permissionModeMap(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && PERMISSION_MODES.has(entry[1]),
  ));
}

function isAbsolutePath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed === "") return false;
  return path.isAbsolute(trimmed);
}

/** 损坏原文中抢救默认目录：只取形如 "default_base_path": "..." 的绝对路径。 */
function salvageStoragePath(raw: string): string | undefined {
  const match = /"default_base_path"\s*:\s*"([^"]*)"/.exec(raw);
  if (match === null) return undefined;
  const value = match[1];
  return isAbsolutePath(value) ? path.normalize(value.trim()) : undefined;
}

/**
 * v1 → v2 迁移：读旧 mode 映射为 v2 selection；旧 theme 字段解构后只忽略（不形成
 * 第二外观轴）。mode 缺失/非法＝回退默认并标记 recovered。
 */
function migrateFromV1(parsed: Record<string, unknown>): LoadResult {
  const legacyAppearance = (typeof parsed.appearance === "object" && parsed.appearance !== null
    ? parsed.appearance
    : {}) as Record<string, unknown>;
  // 旧字段一律解构读取：不出现旧外观生效键（mode/theme 点访问）的生产字面量
  const { mode: legacyMode, theme: legacyTheme = null } = legacyAppearance;
  void legacyTheme; // 只忽略：不恢复、不迁移、不双轨
  // v1 mode ∈ {light, dark, system}，均为 v2 选择值域子集，映射为恒等
  if (typeof legacyMode !== "string" || !isAppearanceSelection(legacyMode)) {
    return { settings: defaults(), recovered: true };
  }
  return {
    settings: carryOverV2Keys(parsed, legacyMode),
    recovered: false,
  };
}

/** v1 旧键域经 v2 同名校验后搬运（mode 之外的键域形状不变）；字号缺失/非法回退标准档。 */
function carryOverV2Keys(parsed: Record<string, unknown>, selection: AppearanceSelection): DeviceSettings {
  const composer = parsed.composer as { last_model_id?: unknown; last_permission_mode?: unknown } | undefined;
  const auth = parsed.auth as { last_account_email?: unknown } | undefined;
  const lastEmail = typeof auth?.last_account_email === "string"
    ? auth.last_account_email.trim().toLowerCase()
    : "";
  const sidebar = parsed.sidebar as { collapsed?: unknown } | undefined;
  const appearance = parsed.appearance as { font_size?: unknown } | undefined;
  const fontSize = isAppearanceFontSize(appearance?.font_size)
    ? appearance.font_size
    : DEFAULT_APPEARANCE_FONT_SIZE;
  return {
    ...defaults(),
    ...parsed,
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: { selection, font_size: fontSize },
    composer: {
      last_model_id: modelMap(composer?.last_model_id),
      last_permission_mode: permissionModeMap(composer?.last_permission_mode),
    },
    auth: { last_account_email: lastEmail || undefined },
    sidebar: { collapsed: sidebar?.collapsed === true },
    tray: sanitizeTray(parsed.tray),
    storage: sanitizeStorage(parsed.storage),
    shortcuts: sanitizeShortcuts(parsed.shortcuts),
    notifications: sanitizeNotifications(parsed.notifications),
    chat: sanitizeChat(parsed.chat),
    automation: sanitizeAutomation(parsed.automation),
  } as DeviceSettings;
}

function sanitizeAutomation(value: unknown): { keep_awake: boolean } {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return { keep_awake: source.keep_awake !== false };
}

/** 读取时逐域归一：非法值回落默认，不牵连其他键域。 */
function sanitizeTray(value: unknown): { close_action: CloseAction; close_hint_seen: boolean } {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const action = source.close_action;
  return {
    close_action: typeof action === "string" && (CLOSE_ACTIONS as readonly string[]).includes(action)
      ? (action as CloseAction)
      : DEFAULT_CLOSE_ACTION,
    close_hint_seen: source.close_hint_seen === true,
  };
}

function sanitizeStorage(value: unknown): { default_base_path?: string } {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (!isAbsolutePath(source.default_base_path)) return {};
  return { default_base_path: path.normalize(source.default_base_path.trim()) };
}

function sanitizeChat(value: unknown): { expand_running_detail: boolean } {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return { expand_running_detail: source.expand_running_detail === true };
}

function sanitizeShortcuts(value: unknown): { overrides: ShortcutOverrides; send_mode: SendMode } {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const validated = validateShortcutOverrides(source.overrides ?? {});
  const mode = source.send_mode;
  return {
    overrides: validated.ok ? validated.value : {},
    send_mode: typeof mode === "string" && (SEND_MODES as readonly string[]).includes(mode)
      ? (mode as SendMode)
      : DEFAULT_SEND_MODE,
  };
}

function sanitizeNotifications(value: unknown): {
  enabled: boolean;
  enabled_types: NotificationType[];
  dnd_window: DndWindow | null;
} {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const raw = source.dnd_window ?? null;
  const window = isValidDndWindow(raw) ? (raw as DndWindow | null) : null;
  return {
    enabled: source.enabled !== false,
    enabled_types: sanitizeNotificationTypes(source.enabled_types),
    dnd_window: window,
  };
}

/**
 * 读取：不存在→默认（未初始化，由调用方决定何时落盘）；损坏→默认＋corrupt 标记＋抢救目录；
 * v1→迁移；v2 非法 selection→回退默认（recovered=true）。
 */
export function loadDeviceSettings(dataRoot: string): LoadResult {
  const file = settingsPath(dataRoot);
  if (!existsSync(file)) {
    return { settings: defaults(), recovered: false };
  }
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return { settings: defaults(), recovered: true, corrupt: true };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // 损坏：原件保留（不覆盖、不删除），尽力抢救已保存的默认目录
    const salvaged = salvageStoragePath(raw);
    const settings = defaults();
    if (salvaged !== undefined) settings.storage = { default_base_path: salvaged };
    return {
      settings,
      recovered: true,
      corrupt: true,
      ...(salvaged === undefined ? {} : { recovered_storage_path: salvaged }),
    };
  }
  try {
    if (typeof parsed !== "object" || parsed === null) {
      return { settings: defaults(), recovered: true, corrupt: true };
    }
    // v1 载体：先迁移再继续（不丢用户已有明度偏好）
    if (parsed.schema_version === 1) {
      return migrateFromV1(parsed);
    }
    if (parsed.schema_version !== SETTINGS_SCHEMA_VERSION) {
      return { settings: defaults(), recovered: true, corrupt: true };
    }
    const appearance = parsed.appearance as { selection?: unknown } | undefined;
    const selection = appearance?.selection;
    if (!isAppearanceSelection(selection)) {
      return { settings: defaults(), recovered: true, corrupt: true };
    }
    return {
      settings: carryOverV2Keys(parsed, selection),
      recovered: false,
    };
  } catch {
    return { settings: defaults(), recovered: true, corrupt: true };
  }
}

/** 部分更新面（显式键域；appearance 内逐键可选）。 */
export type DeviceSettingsPatch = {
  appearance?: { selection?: AppearanceSelection; font_size?: AppearanceFontSize };
  composer?: {
    last_model_id?: Record<string, string>;
    last_permission_mode?: Record<string, string>;
  };
  auth?: { last_account_email?: string };
  sidebar?: { collapsed?: boolean };
  tray?: { close_action?: CloseAction; close_hint_seen?: boolean };
  storage?: { default_base_path?: string };
  shortcuts?: { overrides?: ShortcutOverrides; send_mode?: SendMode };
  notifications?: { enabled?: boolean; enabled_types?: NotificationType[]; dnd_window?: DndWindow | null };
  chat?: { expand_running_detail?: boolean };
  automation?: { keep_awake?: boolean };
} & Record<string, unknown>;

/**
 * 移除某账号的 composer 映射（最近模型/权限档；账号本地数据清除时只清本账号条目，
 * 保留设备全局设置与其他账号映射）。损坏配置不改写原件。
 */
export function removeAccountComposerMappings(dataRoot: string, accountId: string): boolean {
  const loaded = loadDeviceSettings(dataRoot);
  if (loaded.corrupt === true) return false;
  const modelMapValue = { ...(loaded.settings.composer?.last_model_id ?? {}) };
  const permissionMap = { ...(loaded.settings.composer?.last_permission_mode ?? {}) };
  const hadModel = Object.prototype.hasOwnProperty.call(modelMapValue, accountId);
  const hadPermission = Object.prototype.hasOwnProperty.call(permissionMap, accountId);
  if (!hadModel && !hadPermission) return false;
  delete modelMapValue[accountId];
  delete permissionMap[accountId];
  writeAtomic(dataRoot, {
    ...loaded.settings,
    composer: {
      ...loaded.settings.composer,
      last_model_id: modelMapValue,
      last_permission_mode: permissionMap,
    },
  });
  return true;
}

/** 原子写：同目录临时文件 → rename；失败不更新运行值。 */
function writeAtomic(dataRoot: string, next: DeviceSettings): void {
  mkdirSync(dataRoot, { recursive: true });
  const target = settingsPath(dataRoot);
  const temp = path.join(dataRoot, `.${SETTINGS_FILE}.tmp-${process.pid}`);
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(temp, target);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // 临时文件清理失败不掩盖原始写入错误
    }
    throw error;
  }
}

/**
 * 登记缺省默认任务目录（纯 node 版；OS 文档目录下的 UWork 子目录）。
 *
 * 主进程在 ready 后注入 `app.getPath("documents")`（系统 Known Folder 更准），
 * 内核与无主进程环境回落 homedir/Documents；两者都写入同一
 * ``storage.default_base_path`` 字段，持久值优先，不存在两套真源。
 */
let documentsDirectoryProvider: (() => string) | null = null;

/** 主进程注入系统文档目录（Electron `app.getPath("documents")`）。 */
export function setDocumentsDirectoryProvider(provider: () => string): void {
  documentsDirectoryProvider = provider;
}

export function defaultBasePathFor(home?: string): string {
  if (home !== undefined) return path.join(home, "Documents", "UWork");
  const documents = documentsDirectoryProvider?.() ?? path.join(homedir(), "Documents");
  return path.join(documents, "UWork");
}

/**
 * 设备设置初始化（§11.18.1）：**只有配置文件确实缺失才初始化**。
 *
 * 覆盖引导、登录恢复、账号与冒烟启动（KernelSupervisor.startLocked 统一入口）。
 * 文件存在但损坏时保留原件、不在此覆盖——由设置页给出恢复选择。
 *
 * @returns 是否真的执行了初始化
 */
export function ensureDeviceSettingsInitialized(
  dataRoot: string,
  defaultBasePath: string,
): boolean {
  if (existsSync(path.join(dataRoot, SETTINGS_FILE))) return false;
  saveDeviceSettings(dataRoot, { storage: { default_base_path: defaultBasePath } });
  return true;
}

/** 部分更新合并写回（保留其他键域；非法值抛错拒写、不落盘）。 */
export function saveDeviceSettings(
  dataRoot: string,
  patch: DeviceSettingsPatch,
): DeviceSettings {
  const current = loadDeviceSettings(dataRoot).settings;
  const nextSelection = patch.appearance?.selection;
  if (nextSelection !== undefined && !isAppearanceSelection(nextSelection)) {
    throw new Error(`非法外观选择（值域见 APPEARANCE_SELECTIONS）：${String(nextSelection)}`);
  }
  const nextFontSize = patch.appearance?.font_size;
  if (nextFontSize !== undefined && !isAppearanceFontSize(nextFontSize)) {
    throw new Error(`非法字体大小（值域见 APPEARANCE_FONT_SIZES）：${String(nextFontSize)}`);
  }
  const next: DeviceSettings = {
    ...current,
    ...patch,
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: {
      selection: nextSelection ?? current.appearance.selection,
      font_size: nextFontSize ?? current.appearance.font_size,
    },
  };
  if (patch.composer !== undefined) {
    const nextComposer: NonNullable<DeviceSettings["composer"]> = { ...current.composer };
    if (patch.composer.last_model_id !== undefined) {
      const incoming = modelMap(patch.composer.last_model_id);
      if (Object.keys(incoming).length !== Object.keys(patch.composer.last_model_id).length) {
        throw new Error("账号模型映射不合法");
      }
      nextComposer.last_model_id = { ...current.composer?.last_model_id, ...incoming };
    }
    if (patch.composer.last_permission_mode !== undefined) {
      const incoming = permissionModeMap(patch.composer.last_permission_mode);
      if (Object.keys(incoming).length !== Object.keys(patch.composer.last_permission_mode).length) {
        throw new Error("账号权限档映射不合法");
      }
      nextComposer.last_permission_mode = { ...current.composer?.last_permission_mode, ...incoming };
    }
    next.composer = nextComposer;
  }
  if (patch.auth?.last_account_email !== undefined) {
    if (typeof patch.auth.last_account_email !== "string") throw new Error("登录邮箱须为字符串");
    next.auth = { last_account_email: patch.auth.last_account_email.trim().toLowerCase() };
  }
  if (patch.sidebar?.collapsed !== undefined) {
    if (typeof patch.sidebar.collapsed !== "boolean") {
      throw new Error("侧栏折叠位须为布尔值");
    }
    next.sidebar = { collapsed: patch.sidebar.collapsed };
  }
  if (patch.tray !== undefined) {
    const action = patch.tray.close_action;
    if (action !== undefined && !(CLOSE_ACTIONS as readonly string[]).includes(action)) {
      throw new Error(`非法关闭行为（值域见 CLOSE_ACTIONS）：${String(action)}`);
    }
    if (patch.tray.close_hint_seen !== undefined && typeof patch.tray.close_hint_seen !== "boolean") {
      throw new Error("关闭提示位须为布尔值");
    }
    const currentTray = sanitizeTray(current.tray);
    next.tray = {
      close_action: action ?? currentTray.close_action,
      close_hint_seen: patch.tray.close_hint_seen ?? currentTray.close_hint_seen,
    };
  }
  if (patch.storage !== undefined) {
    const value = patch.storage.default_base_path;
    if (value !== undefined && !isAbsolutePath(value)) {
      throw new Error("默认任务目录须为绝对路径");
    }
    const currentStorage = sanitizeStorage(current.storage);
    next.storage = {
      default_base_path: value === undefined
        ? currentStorage.default_base_path
        : path.normalize(value.trim()),
    };
  }
  if (patch.shortcuts !== undefined) {
    if (patch.shortcuts.overrides !== undefined) {
      const validated = validateShortcutOverrides(patch.shortcuts.overrides);
      if (!validated.ok) throw new Error(validated.reason);
    }
    if (
      patch.shortcuts.send_mode !== undefined
      && !(SEND_MODES as readonly string[]).includes(patch.shortcuts.send_mode)
    ) {
      throw new Error(`非法发送方式（值域见 SEND_MODES）：${String(patch.shortcuts.send_mode)}`);
    }
    const currentShortcuts = sanitizeShortcuts(current.shortcuts);
    next.shortcuts = {
      overrides: patch.shortcuts.overrides ?? currentShortcuts.overrides,
      send_mode: patch.shortcuts.send_mode ?? currentShortcuts.send_mode,
    };
  }
  if (patch.chat !== undefined) {
    const value = patch.chat.expand_running_detail;
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error("执行时展开详情须为布尔值");
    }
    const currentChat = sanitizeChat(current.chat);
    next.chat = {
      expand_running_detail: value ?? currentChat.expand_running_detail,
    };
  }
  if (patch.automation !== undefined) {
    const value = patch.automation.keep_awake;
    if (value !== undefined && typeof value !== "boolean") {
      throw new Error("保持本机唤醒须为布尔值");
    }
    const currentAutomation = sanitizeAutomation(current.automation);
    next.automation = { keep_awake: value ?? currentAutomation.keep_awake };
  }
  if (patch.notifications !== undefined) {
    if (patch.notifications.enabled !== undefined && typeof patch.notifications.enabled !== "boolean") {
      throw new Error("通知总开关须为布尔值");
    }
    if (patch.notifications.enabled_types !== undefined) {
      const incoming = sanitizeNotificationTypes(patch.notifications.enabled_types);
      if (incoming.length !== patch.notifications.enabled_types.length) {
        throw new Error("通知类型取值非法");
      }
    }
    if (patch.notifications.dnd_window !== undefined && !isValidDndWindow(patch.notifications.dnd_window)) {
      throw new Error("免打扰时段非法（须为 HH:mm 起止或 null）");
    }
    const currentNotifications = sanitizeNotifications(current.notifications);
    next.notifications = {
      enabled: patch.notifications.enabled ?? currentNotifications.enabled,
      enabled_types: patch.notifications.enabled_types ?? currentNotifications.enabled_types,
      dnd_window: patch.notifications.dnd_window === undefined
        ? currentNotifications.dnd_window
        : patch.notifications.dnd_window,
    };
  }
  writeAtomic(dataRoot, next);
  return next;
}
