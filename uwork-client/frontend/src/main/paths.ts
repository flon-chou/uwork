// 运行时数据根路径常量（生成物：tools/gen_runtime_paths.py；真源=software-design/data-root.md §1.3，勿手改）
// 数据根：env UWORK_DATA_ROOT 覆盖；无 env 时开发（未打包）用 ~/.uwork-dev，生产用 ~/.uwork
import { homedir } from "node:os";
import path from "node:path";
import { app } from "electron";

export const ACCOUNT_KEY_PATTERN = /^[a-z2-7]{12}$/;

const CAPABILITY_KINDS = new Set(["skills", "connectors", "plugins"]);

export function dataRoot(): string {
  const env = process.env.UWORK_DATA_ROOT;
  if (env) return env;
  return path.join(homedir(), app.isPackaged ? ".uwork" : ".uwork-dev");
}

export function accountsRoot(): string {
  return path.join(dataRoot(), "accounts");
}

export function accountDir(accountId: string): string {
  if (!ACCOUNT_KEY_PATTERN.test(accountId)) {
    throw new Error(`非法账号键（须 ^[a-z2-7]{12}$）：${accountId}`);
  }
  return path.join(accountsRoot(), accountId);
}

export function sessionReadFile(accountId: string): string {
  return path.join(accountDir(accountId), "session-read.json");
}

export function capabilitiesDir(kind: string): string {
  if (!CAPABILITY_KINDS.has(kind)) {
    throw new Error(`非法能力种类（须 skills/connectors/plugins）：${kind}`);
  }
  return path.join(dataRoot(), "capabilities", kind);
}

export function pluginDataDir(pluginId: string): string {
  if (!ACCOUNT_KEY_PATTERN.test(pluginId)) {
    throw new Error(`非法插件 ID（须 ^[a-z2-7]{12}$）：${pluginId}`);
  }
  return path.join(dataRoot(), "plugin-data", pluginId);
}

export function managedBinDir(): string {
  return path.join(dataRoot(), "managed-bin");
}

export function quarantineDir(): string {
  return path.join(dataRoot(), "quarantine");
}

export function logsDir(): string {
  return path.join(dataRoot(), "logs");
}

export function crashDir(): string {
  return path.join(dataRoot(), "crash");
}

export function tmpDir(): string {
  return path.join(dataRoot(), "tmp");
}

export function capabilityDownloadsDir(): string {
  return path.join(dataRoot(), "cache", "capability-downloads");
}

export function importStagingDir(): string {
  return path.join(dataRoot(), "cache", "import-staging");
}

export function updateStagingDir(): string {
  return path.join(dataRoot(), "cache", "update-staging");
}

export function localDataClearFile(): string {
  return path.join(dataRoot(), "local-data-clear.json");
}

export function accountNotificationStateFile(accountId: string): string {
  return path.join(accountDir(accountId), "notification-state.json");
}

export function accountPersonalPreferenceFile(accountId: string): string {
  return path.join(accountDir(accountId), "personal-preference.json");
}

export function accountUserHooksFile(accountId: string): string {
  return path.join(accountDir(accountId), "hooks", "hooks.json");
}

export function accountHookDataDir(accountId: string): string {
  return path.join(accountDir(accountId), "hook-data");
}
