/**
 * CLI managed-bin 注册表与 shim 物化（§3.20.7；WorkDeck 先例）。
 * 稳定目录 <data_root>/managed-bin/：内核 spawn PATH 前置；启用写 shim、停用/卸载撤
 * shim 并全量清理残留；registry.json（0600）供内核 path_policy 精确路径可执行豁免；
 * shim 即启动器：调用 uwork-connector-launch 按作用域令牌向内核换取本 CLI 凭证 env
 * 后再 exec 真 bin，shim/registry 零凭证值（Bash/MCP 不继承凭证）。
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const CLI_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REGISTRY_FILE = "registry.json";

export interface ManagedBinEntry {
  name: string;
  binPath: string;
  args: string[];
  env: Record<string, string>;
  pluginId?: string;
  componentPath?: string;
  spawnToken?: string;
  kernelUrl?: string;
  launcherCommand?: string[];
}

export interface ManagedBinConflict {
  name: string;
  owners: string[];
}

export interface ManagedBinResult {
  ok: boolean;
  binDir: string;
  written: string[];
  removed: string[];
  conflicts: ManagedBinConflict[];
  error?: string;
}

export interface KernelRegistryResponse {
  status: number;
  body: Record<string, unknown>;
}

export function shimFileName(name: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? `${name}.cmd` : name;
}

/** 内核 spawn PATH 前置（去重；稳定目录恒为第一位）。 */
export function prependManagedBin(binDir: string, basePath: string | undefined): string {
  const rest = (basePath ?? "").split(path.delimiter)
    .filter((part) => part !== "" && part !== binDir);
  return [binDir, ...rest].join(path.delimiter);
}

function shQuote(text: string): string {
  return `'${text.replace(/'/g, "'\\''")}'`;
}

function winEscape(text: string): string {
  return text.replace(/"/g, '""').replace(/%/g, "%%").replace(/\r?\n/g, " ");
}

function cleanEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (ENV_KEY_RE.test(key) && typeof value === "string") out[key] = value;
  }
  return out;
}

/** shim 单点编译：启动器收作用域令牌换取本 CLI 凭证 env 后 exec 真 bin。 */
export function buildShimContent(
  entry: ManagedBinEntry,
  platform: NodeJS.Platform = process.platform,
): string {
  const launcher = (entry.launcherCommand ?? [])
    .filter((part): part is string => typeof part === "string" && part !== "");
  const kernelUrl = typeof entry.kernelUrl === "string" ? entry.kernelUrl : "";
  const spawnToken = typeof entry.spawnToken === "string" ? entry.spawnToken : "";
  if (launcher.length === 0 || kernelUrl === "" || spawnToken === "") {
    throw new Error("CLI shim 需要启动器命令、内核地址与启动令牌");
  }
  // 选项用 --opt=value：令牌可能以 - 开头，空格分隔会被启动器 argparse 当成新选项
  const launcherArgs = [
    ...launcher,
    `--kernel-url=${kernelUrl}`,
    "--cli",
    `--spawn-token=${spawnToken}`,
    "--",
  ];
  if (platform === "win32") {
    const quote = (text: string) => `"${winEscape(text)}"`;
    return `@echo off\r\nsetlocal DisableDelayedExpansion\r\n${launcherArgs.map(quote).join(" ")} %*\r\n`;
  }
  return `#!/bin/sh\nexec ${launcherArgs.map(shQuote).join(" ")} "$@"\n`;
}

function normalizeEntry(value: ManagedBinEntry): ManagedBinEntry | null {
  if (typeof value.name !== "string" || !CLI_NAME_RE.test(value.name)) return null;
  if (typeof value.binPath !== "string" || !path.isAbsolute(value.binPath)) return null;
  try {
    if (!existsSync(value.binPath) || !statSync(value.binPath).isFile()) return null;
  } catch {
    return null;
  }
  const args = Array.isArray(value.args)
    ? value.args.filter((arg): arg is string => typeof arg === "string")
    : [];
  const env = value.env !== null && typeof value.env === "object" && !Array.isArray(value.env)
    ? cleanEnv(value.env)
    : {};
  const spawnToken = typeof value.spawnToken === "string" ? value.spawnToken : "";
  const kernelUrl = typeof value.kernelUrl === "string" ? value.kernelUrl : "";
  const launcherCommand = Array.isArray(value.launcherCommand)
    ? value.launcherCommand.filter((part): part is string =>
      typeof part === "string" && part !== "")
    : [];
  if (spawnToken === "" || kernelUrl === "" || launcherCommand.length === 0) return null;
  return {
    name: value.name,
    binPath: value.binPath,
    args,
    env,
    spawnToken,
    kernelUrl,
    launcherCommand,
    ...(typeof value.pluginId === "string" && value.pluginId ? { pluginId: value.pluginId } : {}),
    ...(typeof value.componentPath === "string" && value.componentPath
      ? { componentPath: value.componentPath } : {}),
  };
}

function writeAtomic(file: string, content: string, mode: number): void {
  const tmp = `${file}.tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, content, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/** 物化 shim 与 registry 快照；停用/卸载项从稳定目录清除（全量重建）。 */
export function materializeManagedBin(
  binDir: string,
  rawEntries: ManagedBinEntry[],
  options: { platform?: NodeJS.Platform } = {},
): ManagedBinResult {
  const platform = options.platform ?? process.platform;
  const base: ManagedBinResult = { ok: false, binDir, written: [], removed: [], conflicts: [] };
  try {
    const valid: ManagedBinEntry[] = [];
    for (const raw of rawEntries) {
      const entry = normalizeEntry(raw);
      if (entry !== null) valid.push(entry);
    }
    const byName = new Map<string, ManagedBinEntry>();
    const ownersByName = new Map<string, string[]>();
    const conflicts: ManagedBinConflict[] = [];
    for (const entry of valid) {
      const owner = entry.pluginId ?? entry.componentPath ?? entry.binPath;
      const prev = byName.get(entry.name);
      if (prev !== undefined) {
        const existing = conflicts.find((item) => item.name === entry.name);
        const owners = [...new Set([
          ...(existing?.owners ?? [ownersByName.get(entry.name)?.[0] ?? prev.pluginId ?? ""]),
          owner,
        ])].filter((item) => item !== "");
        if (existing) existing.owners = owners;
        else conflicts.push({ name: entry.name, owners });
        byName.delete(entry.name);
        continue;
      }
      byName.set(entry.name, entry);
      ownersByName.set(entry.name, [owner]);
    }
    mkdirSync(binDir, { recursive: true });
    const written: string[] = [];
    const snapshotEntries: Array<Record<string, unknown>> = [];
    const targetFiles = new Set<string>();
    for (const entry of byName.values()) {
      const fileName = shimFileName(entry.name, platform);
      const shimPath = path.join(binDir, fileName);
      writeAtomic(shimPath, buildShimContent(entry, platform), 0o755);
      written.push(entry.name);
      targetFiles.add(fileName);
      snapshotEntries.push({
        name: entry.name,
        ...(entry.pluginId ? { plugin_id: entry.pluginId } : {}),
        ...(entry.componentPath ? { component_path: entry.componentPath } : {}),
        bin_path: entry.binPath,
        shim_path: shimPath,
        args: entry.args,
        env: entry.env,
      });
    }
    const removed: string[] = [];
    for (const dirent of readdirSync(binDir, { withFileTypes: true })) {
      if (!dirent.isFile() && !dirent.isSymbolicLink()) continue;
      if (dirent.name === REGISTRY_FILE || targetFiles.has(dirent.name)) continue;
      if (dirent.name.includes(`.tmp-${process.pid}`)) continue;
      rmSync(path.join(binDir, dirent.name), { force: true });
      removed.push(dirent.name);
    }
    const snapshot = {
      version: 1,
      entries: snapshotEntries,
      ...(conflicts.length > 0 ? { conflicts } : {}),
    };
    writeAtomic(path.join(binDir, REGISTRY_FILE), JSON.stringify(snapshot, null, 2), 0o600);
    return { ok: true, binDir, written, removed, conflicts };
  } catch (error) {
    return {
      ...base,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseLaunch(
  body: Record<string, unknown>,
): { kernelUrl: string; command: string[] } | null {
  const raw = body.launch;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const kernelUrl = typeof item.kernel_url === "string" ? item.kernel_url : "";
  const command = Array.isArray(item.command)
    ? item.command.filter((part): part is string => typeof part === "string" && part !== "")
    : [];
  return kernelUrl !== "" && command.length > 0 ? { kernelUrl, command } : null;
}

function parseRegistryEntries(body: Record<string, unknown>): ManagedBinEntry[] | null {
  const launch = parseLaunch(body);
  if (launch === null) return null;
  const rawEntries = Array.isArray(body.entries) ? body.entries : [];
  const entries: ManagedBinEntry[] = [];
  for (const raw of rawEntries) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (item.available === false) continue;
    if (typeof item.name !== "string" || item.name === "") continue;
    if (typeof item.bin_path !== "string" || item.bin_path === "") continue;
    if (typeof item.spawn_token !== "string" || item.spawn_token === "") continue;
    const args = Array.isArray(item.args)
      ? item.args.filter((arg): arg is string => typeof arg === "string") : [];
    const env: Record<string, string> = {};
    if (typeof item.env === "object" && item.env !== null && !Array.isArray(item.env)) {
      for (const [key, value] of Object.entries(item.env as Record<string, unknown>)) {
        if (typeof value === "string") env[key] = value;
      }
    }
    entries.push({
      name: item.name,
      binPath: item.bin_path,
      args,
      env,
      spawnToken: item.spawn_token,
      kernelUrl: launch.kernelUrl,
      launcherCommand: launch.command,
      ...(typeof item.plugin_id === "string" ? { pluginId: item.plugin_id } : {}),
      ...(typeof item.component_path === "string" ? { componentPath: item.component_path } : {}),
    });
  }
  return entries;
}

/** 从内核注册表拉取并物化（非 200/异常不清空既有 shim，保守保留现值）。 */
export async function refreshManagedBin(
  binDir: string,
  fetchRegistry: () => Promise<KernelRegistryResponse>,
): Promise<ManagedBinResult> {
  let response: KernelRegistryResponse;
  try {
    response = await fetchRegistry();
  } catch (error) {
    return {
      ok: false, binDir, written: [], removed: [], conflicts: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
  if (response.status !== 200) {
    return {
      ok: false, binDir, written: [], removed: [], conflicts: [],
      error: `内核 CLI 注册表不可用（HTTP ${response.status}）`,
    };
  }
  const entries = parseRegistryEntries(response.body);
  if (entries === null) {
    return {
      ok: false, binDir, written: [], removed: [], conflicts: [],
      error: "内核 CLI 注册表缺少启动器信息",
    };
  }
  return materializeManagedBin(binDir, entries);
}

/** 账号就绪/能力变更后刷新 managed-bin（内核不可达/切号拒签均不抛）。 */
export async function refreshManagedBinForAccount(accountId: string): Promise<ManagedBinResult> {
  try {
    const [{ kernelTicketJson }, { managedBinDir }] = await Promise.all([
      import("./auth"),
      import("./paths"),
    ]);
    return await refreshManagedBin(managedBinDir(), () =>
      kernelTicketJson("/v1/capabilities/cli", undefined, {}, accountId));
  } catch (error) {
    return {
      ok: false, binDir: "", written: [], removed: [], conflicts: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
