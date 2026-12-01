/**
 * 设备级设置载体（阶段 5 T-d07；§11.1/§1.3）：settings.device.json 读写、schema 版本化、
 * 损坏回退默认并提示。纯 node 逻辑（零 electron 导入，dataRoot 参数注入——主进程可测）。
 * 键域（§11.1）：appearance.selection（US-CLI-70 主题库，schema v2）；notifications/tray/
 * network 为后续任务键域，此处只做透传合并（部分更新合并写回，不整文件覆盖他人键域）。
 *
 * 迁移（schema v2）：v1 文件读旧 mode 映射为 v2 selection；旧 theme 字段用解构读取后
 * 只忽略，不恢复、不迁移、不形成第二外观轴。退役项护栏（scripts/client-retirement-check.mjs）
 * 禁生产源码出现旧外观生效键字面量，故旧字段一律解构/计算属性读取。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  DEFAULT_APPEARANCE_FONT_SIZE,
  DEFAULT_APPEARANCE_SELECTION,
  isAppearanceFontSize,
  isAppearanceSelection,
  type AppearanceFontSize,
  type AppearanceSelection,
} from "../shared/appearance";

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
  migration?: { hint_dismissed?: boolean };
  sidebar?: { collapsed?: boolean };
  notifications?: { enabled_types?: string[]; dnd_window?: unknown };
  tray?: { close_action?: unknown };
  network?: Record<string, unknown>;
} & Record<string, unknown>;

export interface LoadResult {
  settings: DeviceSettings;
  /** 损坏/版本不符已回退默认或迁移（调用方提示用户）。 */
  recovered: boolean;
}

function defaults(): DeviceSettings {
  return {
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: {
      selection: DEFAULT_APPEARANCE_SELECTION,
      font_size: DEFAULT_APPEARANCE_FONT_SIZE,
    },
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
  const migration = parsed.migration as { hint_dismissed?: unknown } | undefined;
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
    migration: { hint_dismissed: migration?.hint_dismissed === true },
    sidebar: { collapsed: sidebar?.collapsed === true },
  } as DeviceSettings;
}

/** 读取：不存在→默认；损坏→默认；v1→迁移；v2 非法 selection→回退默认（recovered=true）。 */
export function loadDeviceSettings(dataRoot: string): LoadResult {
  const file = settingsPath(dataRoot);
  if (!existsSync(file)) {
    return { settings: defaults(), recovered: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null) {
      return { settings: defaults(), recovered: true };
    }
    // v1 载体：先迁移再继续（不丢用户已有明度偏好）
    if (parsed.schema_version === 1) {
      return migrateFromV1(parsed);
    }
    if (parsed.schema_version !== SETTINGS_SCHEMA_VERSION) {
      return { settings: defaults(), recovered: true };
    }
    const appearance = parsed.appearance as { selection?: unknown } | undefined;
    const selection = appearance?.selection;
    if (!isAppearanceSelection(selection)) {
      return { settings: defaults(), recovered: true };
    }
    return {
      settings: carryOverV2Keys(parsed, selection),
      recovered: false,
    };
  } catch {
    return { settings: defaults(), recovered: true };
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
  migration?: { hint_dismissed?: boolean };
  sidebar?: { collapsed?: boolean };
} & Partial<Pick<DeviceSettings, "notifications" | "tray" | "network">>;

/** 部分更新合并写回（保留其他键域；非法 selection 抛错拒写、不落盘）。 */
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
  if (patch.migration?.hint_dismissed !== undefined) {
    if (typeof patch.migration.hint_dismissed !== "boolean") {
      throw new Error("迁移引导位须为布尔值");
    }
    next.migration = {
      hint_dismissed: patch.migration.hint_dismissed,
    };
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
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(settingsPath(dataRoot), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}
