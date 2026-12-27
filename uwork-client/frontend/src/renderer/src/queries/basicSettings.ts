/**
 * 基础设置查询（§11.18.2）：通用/存储/快捷键/通知四域。
 *
 * 设备级配置：本机唯一，取设备查询键（不含账号维度）。
 * 写操作成功后失效对应查询，使界面回到服务端（主进程）真实状态。
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deviceKey } from "./keys";
import { SHORTCUT_COMMANDS, commandDefaultKeys, isMacPlatform } from "../../../shared/basic-settings";
import type {
  GeneralSettingsView,
  LocalDataView,
  NotificationsView,
  ShortcutsView,
  StorageSettingsView,
} from "../api";

export const GENERAL_SETTINGS_KEY = deviceKey("general-settings");
export const STORAGE_SETTINGS_KEY = deviceKey("storage-settings");
export const SHORTCUTS_KEY = deviceKey("shortcuts");
export const NOTIFICATIONS_KEY = deviceKey("notifications");

/** 缺桥时显式报错（不静默回落默认值）。 */
function basicBridge(): NonNullable<typeof window.uwork.basic> {
  const bridge = window.uwork.basic;
  if (bridge === undefined) {
    const error = new Error("基础设置通道不可用") as Error & { bridgeMissing?: boolean };
    error.bridgeMissing = true;
    throw error;
  }
  return bridge;
}

export function useGeneralSettings() {
  return useQuery({
    queryKey: GENERAL_SETTINGS_KEY,
    queryFn: async (): Promise<GeneralSettingsView> => basicBridge().getGeneral(),
  });
}

export function useSetCloseAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (action: string) => basicBridge().setCloseAction(action),
    onSuccess: () => { void client.invalidateQueries({ queryKey: GENERAL_SETTINGS_KEY }); },
  });
}

export function useSetOpenAtLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (enabled: boolean) => basicBridge().setOpenAtLogin(enabled),
    onSuccess: () => { void client.invalidateQueries({ queryKey: GENERAL_SETTINGS_KEY }); },
  });
}

export function useStorageSettings() {
  return useQuery({
    queryKey: STORAGE_SETTINGS_KEY,
    queryFn: async (): Promise<StorageSettingsView> => basicBridge().getStorage(),
  });
}

export function useChooseDefaultDirectory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => basicBridge().chooseDefaultDirectory(),
    onSuccess: () => { void client.invalidateQueries({ queryKey: STORAGE_SETTINGS_KEY }); },
  });
}

export function useResetDefaultDirectory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => basicBridge().resetDefaultDirectory(),
    onSuccess: () => { void client.invalidateQueries({ queryKey: STORAGE_SETTINGS_KEY }); },
  });
}

export function useOpenDirectory() {
  return useMutation({
    mutationFn: async (kind: string) => basicBridge().openDirectory(kind),
  });
}

export function useShortcuts() {
  return useQuery({
    queryKey: SHORTCUTS_KEY,
    queryFn: async (): Promise<ShortcutsView> => basicBridge().getShortcuts(),
  });
}

/** 最终生效表 → 命令 ID→键串映射（null＝禁用）；消费方只读不改。 */
export function shortcutBindings(view: ShortcutsView | undefined): Record<string, string | null> {
  const bindings: Record<string, string | null> = {};
  if (view === undefined) {
    // 桥接缺失时回落共享注册表的默认键（同一真源，不是第二份默认键表）
    const platform = isMacPlatform() ? "darwin" : "win32";
    for (const command of SHORTCUT_COMMANDS) {
      bindings[command.id] = commandDefaultKeys(command, platform);
    }
    return bindings;
  }
  for (const command of view.commands) bindings[command.id] = command.keys;
  return bindings;
}

export function useSetShortcuts() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (payload: { overrides: Record<string, string | null>; send_mode: string }) =>
      basicBridge().setShortcuts(payload),
    onSuccess: () => { void client.invalidateQueries({ queryKey: SHORTCUTS_KEY }); },
  });
}

export function useResetShortcuts() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => basicBridge().resetShortcuts(),
    onSuccess: () => { void client.invalidateQueries({ queryKey: SHORTCUTS_KEY }); },
  });
}

export function useResetShortcut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (commandId: string) => basicBridge().resetShortcut(commandId),
    onSuccess: () => { void client.invalidateQueries({ queryKey: SHORTCUTS_KEY }); },
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: NOTIFICATIONS_KEY,
    queryFn: async (): Promise<NotificationsView> => basicBridge().getNotifications(),
  });
}

export function useSetNotifications() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (payload: {
      enabled?: boolean;
      enabled_types?: string[];
      dnd_window?: { start: string; end: string } | null;
    }) => basicBridge().setNotifications(payload),
    onSuccess: () => { void client.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }); },
  });
}

export function useTestNotification() {
  return useMutation({
    mutationFn: async () => basicBridge().testNotification(),
  });
}

export const LOCAL_DATA_KEY = deviceKey("local-data");

/** 本地数据统计（US-CLI-52；§11.18.6）。 */
export function useLocalData() {
  return useQuery({
    queryKey: LOCAL_DATA_KEY,
    queryFn: async (): Promise<LocalDataView> => localDataBridge().get(),
  });
}

/** 分类清理（缓存/临时/历史日志/当前账号）；确认位由页面负责。 */
export function useClearLocalData() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (kind: string) => localDataBridge().clear({ kind, confirmed: true }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: LOCAL_DATA_KEY }); },
  });
}

function localDataBridge(): NonNullable<typeof window.uwork.localData> {
  const bridge = window.uwork.localData;
  if (bridge === undefined) {
    const error = new Error("本地数据通道不可用") as Error & { bridgeMissing?: boolean };
    error.bridgeMissing = true;
    throw error;
  }
  return bridge;
}
