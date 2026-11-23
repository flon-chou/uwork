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

/** 皮肤键域（§11.1 appearance.theme；注册表真源在渲染层 theme/skins.ts，此处只校验已知 id）。 */
export const DEFAULT_SKIN_ID = "default";
const SKIN_IDS = new Set(["default", "dai"]);

/** 键域结构（仅约束已知键；未知键域透传保留——schema 版本化升级不丢数据）。 */
export interface DeviceSettings {
  schema_version: number;
  appearance: { mode: AppearanceMode; theme: string };
  composer?: { last_model_id?: Record<string, string> };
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
    appearance: { mode: DEFAULT_APPEARANCE_MODE, theme: DEFAULT_SKIN_ID },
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
    // 旧载体无 theme 键＝默认皮肤（不算损坏）；非法 id 回落默认
    const theme =
      typeof appearance?.theme === "string" && SKIN_IDS.has(appearance.theme)
        ? appearance.theme
        : DEFAULT_SKIN_ID;
    const composer = parsed.composer as { last_model_id?: unknown } | undefined;
    const migration = parsed.migration as { hint_dismissed?: unknown } | undefined;
    const sidebar = parsed.sidebar as { collapsed?: unknown } | undefined;
    return {
      settings: {
        ...defaults(), ...parsed,
        appearance: { mode, theme },
        composer: { last_model_id: modelMap(composer?.last_model_id) },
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
  composer?: { last_model_id?: Record<string, string> };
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
  const nextTheme = patch.appearance?.theme;
  if (nextTheme !== undefined && !SKIN_IDS.has(nextTheme)) {
    throw new Error(`非法皮肤：${String(nextTheme)}`);
  }
  const next: DeviceSettings = {
    ...current,
    ...patch,
    schema_version: SETTINGS_SCHEMA_VERSION,
    appearance: {
      mode: nextMode ?? current.appearance.mode,
      theme: nextTheme ?? current.appearance.theme,
    },
  };
  if (patch.composer?.last_model_id !== undefined) {
    const incoming = modelMap(patch.composer.last_model_id);
    if (Object.keys(incoming).length !== Object.keys(patch.composer.last_model_id).length) {
      throw new Error("账号模型映射不合法");
    }
    next.composer = {
      last_model_id: { ...current.composer?.last_model_id, ...incoming },
    };
  }
  if (patch.migration?.hint_dismissed !== undefined) {
    if (typeof patch.migration.hint_dismissed !== "boolean") {
      throw new Error("迁移引导位须为布尔值");
    }
    next.migration = {
      hint_dismissed: patch.migration.hint_dismissed,
    };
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
