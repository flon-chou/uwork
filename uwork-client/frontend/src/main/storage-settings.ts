/**
 * 存储设置域（US-CLI-201；§11.18.5）。
 *
 * 职责：默认任务目录的读取、选择、恢复默认、真实占用统计与目录打开。
 * 主进程是唯一写者；目录选择器只在主进程，渲染层不得提交任意目录。
 * 修改默认目录只影响之后新建的任务——既有 execution_root 快照不改、不搬移文件。
 */

import { accessSync, constants, existsSync, lstatSync, promises as fsp, readdirSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { app, dialog, shell } from "electron";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";
import { dataRoot } from "./paths";

/** 系统目录黑名单（与内核 space/folders.py 同口径；根目录自身同拒）。 */
const SYSTEM_DIR_DENYLIST: readonly string[] = [
  "/",
  "/System",
  "/Library",
  "/Applications",
  "/usr",
  "/etc",
  "/private/etc",
  "/bin",
  "/sbin",
  "/var",
  "/private/var",
  "/tmp",
  "/private/tmp",
  "/dev",
  "/proc",
  "/sys",
];

export const STORAGE_DIRECTORY_KINDS = ["application", "default"] as const;
export type StorageDirectoryKind = typeof STORAGE_DIRECTORY_KINDS[number];

export class StoragePathError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.reason = reason;
    this.name = "StoragePathError";
  }
}

/** 缺省默认任务目录：OS 文档目录下的 UWork 子目录。 */
export function defaultBasePath(): string {
  return path.join(app.getPath("documents"), "UWork");
}

/** 归一化并判绝对路径。 */
function normalizeAbsolute(value: string): string {
  return path.normalize(path.resolve(value.trim()));
}

function caseFold(value: string): string {
  return process.platform === "win32" || process.platform === "darwin"
    ? value.toLowerCase()
    : value;
}

/** 取真实路径（目标不存在时逐级取最近存在祖先的 realpath 再拼回）。 */
function realPathForCheck(target: string): string {
  const absolute = path.resolve(target);
  let current = absolute;
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(current);
      return tail.length === 0 ? real : path.join(real, ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

/** 当前用户自有且非全局可写（如 macOS /var/folders 临时目录）：不算系统状态目录。 */
function isUserOwnedDirectory(target: string): boolean {
  if (process.platform === "win32") return false;
  let current = target;
  for (;;) {
    try {
      const stats = statSync(current);
      const uid = process.getuid?.();
      return uid !== undefined && stats.uid === uid && (stats.mode & 0o002) === 0;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }
}

/** 系统目录判定：按真实路径与目录树比对，覆盖 macOS /var→/private/var 与系统子树。 */
export function isSystemDirectory(target: string): boolean {
  if (target.trim() === "") return false;
  const resolved = caseFold(realPathForCheck(target));
  for (const denied of SYSTEM_DIR_DENYLIST) {
    const normalized = caseFold(path.resolve(denied));
    const inside = resolved === normalized || resolved.startsWith(`${normalized}${path.sep}`);
    if (!inside) continue;
    if (isUserOwnedDirectory(resolved)) continue;
    return true;
  }
  return false;
}

/** 数据根内部路径判定：默认任务目录不得落在数据根内（账号清除会删账号目录）。 */
export function isInsideDataRoot(target: string): boolean {
  if (target.trim() === "") return false;
  const root = caseFold(realPathForCheck(dataRoot()));
  const resolved = caseFold(realPathForCheck(target));
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

const windowsDriveKindCache = new Map<string, "fixed" | "other" | "unknown">();

function windowsDriveKind(target: string): "fixed" | "other" | "unknown" {
  if (process.platform !== "win32") return "fixed";
  const root = path.parse(target).root;
  if (root === "") return "unknown";
  const cached = windowsDriveKindCache.get(root);
  if (cached !== undefined) return cached;
  let kind: "fixed" | "other" | "unknown" = "unknown";
  try {
    const script = `[System.IO.DriveInfo]::new('${root.replace(/'/g, "''")}').DriveType`;
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 4000, encoding: "utf8" },
    ).trim().toLowerCase();
    if (output === "fixed") kind = "fixed";
    else if (["removable", "network", "cdrom", "ram", "no root directory", "unknown"].includes(output)) {
      kind = "other";
    }
  } catch {
    kind = "unknown";
  }
  windowsDriveKindCache.set(root, kind);
  return kind;
}

/** 网络盘/可移动盘/挂载卷判定（保守；未知不伪称固定盘）。 */
function isMountOrNetworkPath(target: string): boolean {
  if (process.platform === "win32") {
    const root = path.parse(target).root;
    if (target.startsWith("\\\\")) return true; // UNC
    if (root === "") return true;
    if (target.length <= root.length + 1) return true; // 卷根本身（如 C:\）
    return windowsDriveKind(target) !== "fixed";
  }
  if (process.platform === "darwin") {
    const resolved = realPathForCheck(target);
    const parts = resolved.split(path.sep);
    return parts.length >= 2 && parts[1] === "Volumes";
  }
  return false;
}

/**
 * 路径安全预检（保存时）：绝对路径、非系统目录树、不在数据根内、非网络/挂载卷、
 * 真实路径与读写可用；符号链接/junction 以真实路径复核。
 */
export function validateBasePath(value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new StoragePathError("默认任务目录不能为空");
  }
  if (!path.isAbsolute(value.trim())) {
    throw new StoragePathError("默认任务目录须为绝对路径");
  }
  const normalized = normalizeAbsolute(value);
  const real = realPathForCheck(normalized);
  if (isSystemDirectory(real)) {
    throw new StoragePathError("默认任务目录不能位于系统目录");
  }
  if (isInsideDataRoot(real)) {
    throw new StoragePathError("默认任务目录不能位于应用数据目录内");
  }
  if (isMountOrNetworkPath(normalized) || isMountOrNetworkPath(real)) {
    throw new StoragePathError("默认任务目录不能位于网络盘、可移动盘或系统挂载卷");
  }
  if (existsSync(normalized)) {
    let stats;
    try {
      stats = statSync(normalized);
    } catch {
      throw new StoragePathError("默认任务目录不可读取");
    }
    if (!stats.isDirectory()) {
      throw new StoragePathError("默认任务目录须为目录");
    }
    try {
      accessSync(normalized, constants.R_OK | constants.W_OK);
    } catch {
      throw new StoragePathError("默认任务目录不可读写");
    }
  } else {
    const ancestor = path.dirname(real);
    if (existsSync(ancestor)) {
      try {
        if (!statSync(ancestor).isDirectory()) throw new Error("not-dir");
        accessSync(ancestor, constants.R_OK | constants.W_OK);
      } catch {
        throw new StoragePathError("默认任务目录的上级路径不可写");
      }
    }
  }
  return normalized;
}

export interface StorageView {
  default_base_path: string;
  is_default: boolean;
  application_data_path: string;
  data_root: string;
  /** 设备配置损坏（未确认）：不静默回落默认，保留原件并以恢复选择处理。 */
  config_corrupt: boolean;
  recovered_storage_path?: string;
}

/** 读取存储设置视图。 */
export function readStorageView(): StorageView {
  const loaded = loadDeviceSettings(dataRoot());
  const corrupt = loaded.corrupt === true;
  const configured = loaded.settings.storage?.default_base_path;
  const fallback = defaultBasePath();
  const value = configured ?? (corrupt ? "" : fallback);
  return {
    default_base_path: value,
    is_default: !corrupt
      && (configured === undefined || path.resolve(configured) === path.resolve(fallback)),
    application_data_path: app.getPath("userData"),
    data_root: dataRoot(),
    config_corrupt: corrupt,
    ...(loaded.recovered_storage_path === undefined
      ? {}
      : { recovered_storage_path: loaded.recovered_storage_path }),
  };
}

/** 选择默认任务目录（主进程系统选择器；取消返回 null）。 */
export async function chooseDefaultDirectory(current: string): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: "选择新任务的默认文件位置",
    defaultPath: current !== "" && existsSync(current) ? current : defaultBasePath(),
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const chosen = result.filePaths[0];
  const normalized = validateBasePath(chosen);
  saveDeviceSettings(dataRoot(), { storage: { default_base_path: normalized } });
  return normalized;
}

/** 恢复默认目录（OS 文档目录下的 UWork）。 */
export function resetDefaultDirectory(): StorageView {
  saveDeviceSettings(dataRoot(), { storage: { default_base_path: defaultBasePath() } });
  return readStorageView();
}

/** 打开目录（kind 越界拒写）。 */
export async function openDirectory(kind: string): Promise<{ opened: boolean; path: string }> {
  if (!(STORAGE_DIRECTORY_KINDS as readonly string[]).includes(kind)) {
    throw new StoragePathError(`非法目录种类：${kind}`);
  }
  const target = kind === "application" ? app.getPath("userData") : readStorageView().default_base_path;
  if (target === "") {
    throw new StoragePathError("默认任务目录尚未确认");
  }
  if (!existsSync(target)) {
    throw new StoragePathError(`目录不存在：${target}`);
  }
  const error = await shell.openPath(target);
  return { opened: error === "", path: target };
}

export interface DirectoryUsage {
  path: string;
  bytes: number;
  files: number;
  directories: number;
  exists: boolean;
  /** 统计失败原因（权限/符号链接等）；存在即不抛错 */
  error?: string;
}

/**
 * 真实占用统计（异步遍历，不跟随符号链接 lstat；只统计本产品已知根，不扫系统目录）。
 */
export async function directoryUsage(target: string): Promise<DirectoryUsage> {
  if (target === "" || !existsSync(target)) {
    return { path: target, bytes: 0, files: 0, directories: 0, exists: false };
  }
  let bytes = 0;
  let files = 0;
  let directories = 0;
  const visit = async (current: string): Promise<void> => {
    const entries = await fsp.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      let stats;
      try {
        stats = await fsp.lstat(full);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue; // 不跟随符号链接，避免越界统计与环
      if (stats.isDirectory()) {
        directories += 1;
        await visit(full);
      } else if (stats.isFile()) {
        files += 1;
        bytes += stats.size;
      }
    }
  };
  try {
    await visit(target);
  } catch (error) {
    return {
      path: target,
      bytes,
      files,
      directories,
      exists: true,
      error: error instanceof Error ? error.name : "unknown",
    };
  }
  return { path: target, bytes, files, directories, exists: true };
}
