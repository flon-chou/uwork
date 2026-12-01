/**
 * 设备级设置载体（阶段 5 T-d07；§11.1/§1.3）：settings.device.json 读写、schema 版本化、
 * 损坏回退默认并提示。纯 node 逻辑（零 electron 导入，dataRoot 参数注入——主进程可测）。
 * 键域（§11.1）：appearance.mode（US-CLI-70）；notifications/tray/network 为后续任务键域，
 * 此处只做透传合并（部分更新合并写回，不整文件覆盖他人键域）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SETTINGS_SCHEMA_VERSION = 1;
export const SETTINGS_FILE = "settings.device.json";

export type AppearanceMode = "light" | "dark" | "system";
export const DEFAULT_APPEARANCE_MODE: AppearanceMode = "system";
const APPEARANCE_MODES = new Set<AppearanceMode>(["light", "dark", "system"]);

/** 键域结构（仅约束已知键；未知键域透传保留——schema 版本化升级不丢数据）。 */
export interface DeviceSettings {
  schema_version: number;
  appearance: { mode: AppearanceMode };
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
  [key: string]: unknown;
}

export interface LoadResult {
  settings: DeviceSettings;
  /** 损坏/版本不符已回退默认（调用方提示用户）。 */
  recovered: boolean;
}

function defaults(): DeviceSettings {
  return {
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: { mode: DEFAULT_APPEARANCE_MODE },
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

/** 读取：不存在→默认；解析失败/schema 版本不符→回退默认（recovered=true）。 */
export function loadDeviceSettings(dataRoot: string): LoadResult {
  const file = settingsPath(dataRoot);
  if (!existsSync(file)) {
    return { settings: defaults(), recovered: false };
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<DeviceSettings>;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      parsed.schema_version !== SETTINGS_SCHEMA_VERSION
    ) {
      return { settings: defaults(), recovered: true };
    }
    const appearance = parsed.appearance as { mode?: unknown; theme?: unknown } | undefined;
    const mode = appearance?.mode;
    if (typeof mode !== "string" || !APPEARANCE_MODES.has(mode as AppearanceMode)) {
      return { settings: defaults(), recovered: true };
    }
    // 旧载体主题键只忽略，不作为损坏，也不形成第二外观轴。
    const composer = parsed.composer as { last_model_id?: unknown; last_permission_mode?: unknown } | undefined;
    const migration = parsed.migration as { hint_dismissed?: unknown } | undefined;
    const auth = parsed.auth as { last_account_email?: unknown } | undefined;
    const lastEmail = typeof auth?.last_account_email === "string"
      ? auth.last_account_email.trim().toLowerCase()
      : "";
    const sidebar = parsed.sidebar as { collapsed?: unknown } | undefined;
    return {
      settings: {
        ...defaults(), ...parsed,
        appearance: { mode },
        composer: {
          last_model_id: modelMap(composer?.last_model_id),
          last_permission_mode: permissionModeMap(composer?.last_permission_mode),
        },
        auth: { last_account_email: lastEmail || undefined },
        migration: { hint_dismissed: migration?.hint_dismissed === true },
        sidebar: { collapsed: sidebar?.collapsed === true },
      } as DeviceSettings,
      recovered: false,
    };
  } catch {
    return { settings: defaults(), recovered: true };
  }
}

/** 部分更新面（显式键域；appearance 内逐键可选，含索引签名的类型经 Omit 会丢失具体属性）。 */
export type DeviceSettingsPatch = {
  appearance?: Partial<DeviceSettings["appearance"]>;
  composer?: {
    last_model_id?: Record<string, string>;
    last_permission_mode?: Record<string, string>;
  };
  auth?: { last_account_email?: string };
  migration?: { hint_dismissed?: boolean };
  sidebar?: { collapsed?: boolean };
} & Partial<Pick<DeviceSettings, "notifications" | "tray" | "network">>;

/** 部分更新合并写回（保留其他键域；非法 mode/theme 抛错拒写）。 */
export function saveDeviceSettings(
  dataRoot: string,
  patch: DeviceSettingsPatch,
): DeviceSettings {
  const current = loadDeviceSettings(dataRoot).settings;
  const nextMode = patch.appearance?.mode;
  if (nextMode !== undefined && !APPEARANCE_MODES.has(nextMode)) {
    throw new Error(`非法外观模式（须 light/dark/system）：${String(nextMode)}`);
  }
  const next: DeviceSettings = {
    ...current,
    ...patch,
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: { mode: nextMode ?? current.appearance.mode },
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
