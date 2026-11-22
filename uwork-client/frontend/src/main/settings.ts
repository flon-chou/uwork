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
  return { schema_version: SETTINGS_SCHEMA_VERSION, appearance: { mode: DEFAULT_APPEARANCE_MODE } };
}

function settingsPath(dataRoot: string): string {
  return path.join(dataRoot, SETTINGS_FILE);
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
    const appearance = parsed.appearance as { mode?: unknown } | undefined;
    const mode = appearance?.mode;
    if (typeof mode !== "string" || !APPEARANCE_MODES.has(mode as AppearanceMode)) {
      return { settings: defaults(), recovered: true };
    }
    return {
      settings: { ...defaults(), ...parsed, appearance: { mode } } as DeviceSettings,
      recovered: false,
    };
  } catch {
    return { settings: defaults(), recovered: true };
  }
}

/** 部分更新面（显式键域；含索引签名的类型经 Omit 会丢失具体属性，故显式 Pick）。 */
export type DeviceSettingsPatch = Partial<
  Pick<DeviceSettings, "appearance" | "notifications" | "tray" | "network">
>;

/** 部分更新合并写回（保留其他键域；非法 mode 抛错拒写）。 */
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
  mkdirSync(dataRoot, { recursive: true });
  writeFileSync(settingsPath(dataRoot), `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}
