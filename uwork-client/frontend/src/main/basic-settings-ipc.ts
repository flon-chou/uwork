/**
 * 基础设置 IPC 面（US-CLI-55/57/201/202；§11.18.2）。
 *
 * 通道登记以软件设计 §11.18.2 为唯一真源：主进程是唯一写者与唯一系统状态来源，
 * 渲染层不得提交任意目录、账号或系统判定结果。
 */

import { BrowserWindow, ipcMain } from "electron";
import { app } from "electron";
import { dataRoot } from "./paths";
import { loadDeviceSettings, saveDeviceSettings } from "./settings";
import {
  readOpenAtLogin,
  writeOpenAtLogin,
  type LoginItemHost,
} from "./app-lifecycle";
import {
  chooseDefaultDirectory,
  openDirectory,
  readStorageView,
  resetDefaultDirectory,
  directoryUsage,
  StoragePathError,
} from "./storage-settings";
import {
  readNotificationSettings,
  testNotification,
} from "./notifications";
import { activeAccountId } from "./auth";
import {
  clearAccountData,
  clearCategory,
  continueClearOperation,
  getClearOperation,
  LOCAL_DATA_KINDS,
  readKernelOccupancy,
  readLocalDataView,
  stopClearOperation,
} from "./local-data";
import { currentExitAccount, newExitRequestId, requestExitSummary } from "./app-lifecycle";
import {
  buildEffectiveShortcuts,
  findShortcutConflicts,
  isReservedKeyCombo,
  keyComboDisplayParts,
  validateShortcutOverrides,
  type ShortcutOverrides,
} from "../shared/basic-settings";

/** Electron 应用对象满足登录项窄接口（保持可注入以便定向测试）。 */
const loginItemHost: LoginItemHost = {
  isPackaged: () => app.isPackaged,
  platform: process.platform,
  getLoginItemSettings: (options) => app.getLoginItemSettings(options),
  setLoginItemSettings: (settings) => app.setLoginItemSettings(settings),
  getPath: (name) => app.getPath(name),
};

function currentOverrides(): ShortcutOverrides {
  const { settings } = loadDeviceSettings(dataRoot());
  return settings.shortcuts?.overrides ?? {};
}

export function registerBasicSettingsIpc(): void {
  // —— 通用（US-CLI-55）——
  ipcMain.handle("settings:getGeneral", async () => {
    const { settings } = loadDeviceSettings(dataRoot());
    return {
      close_action: settings.tray?.close_action ?? "background",
      close_hint_seen: settings.tray?.close_hint_seen === true,
      open_at_login: readOpenAtLogin(loginItemHost),
      app_version: app.getVersion(),
    };
  });

  ipcMain.handle("settings:setCloseAction", async (_e, action: unknown) => {
    if (action !== "background" && action !== "quit") {
      throw new Error(`非法关闭行为：${String(action)}`);
    }
    saveDeviceSettings(dataRoot(), { tray: { close_action: action } });
    return { close_action: action };
  });

  ipcMain.handle("settings:setOpenAtLogin", async (_e, enabled: unknown) => {
    if (typeof enabled !== "boolean") throw new Error("开机启动开关须为布尔值");
    const state = writeOpenAtLogin(loginItemHost, enabled);
    return { open_at_login: state };
  });

  ipcMain.handle("settings:dismissCloseHint", async () => {
    saveDeviceSettings(dataRoot(), { tray: { close_hint_seen: true } });
    return { close_hint_seen: true };
  });

  // —— 存储（US-CLI-201）——
  ipcMain.handle("settings:getStorage", async () => {
    const view = readStorageView();
    return {
      ...view,
      usage: await directoryUsage(view.default_base_path),
      application_usage: await directoryUsage(view.application_data_path),
    };
  });

  ipcMain.handle("settings:chooseDefaultDirectory", async () => {
    const current = readStorageView().default_base_path;
    try {
      const chosen = await chooseDefaultDirectory(current);
      if (chosen === null) return { path: null, canceled: true };
      return { path: chosen, canceled: false };
    } catch (error) {
      if (error instanceof StoragePathError) {
        return { path: null, canceled: false, error: error.reason };
      }
      throw error;
    }
  });

  ipcMain.handle("settings:resetDefaultDirectory", async () => {
    const view = resetDefaultDirectory();
    return { default_base_path: view.default_base_path, is_default: true };
  });

  ipcMain.handle("settings:openDirectory", async (_e, kind: unknown) => {
    if (typeof kind !== "string") throw new Error("目录种类须为字符串");
    return openDirectory(kind);
  });

  // —— 快捷键（US-CLI-202）——
  ipcMain.handle("settings:getShortcuts", async () => {
    const { settings } = loadDeviceSettings(dataRoot());
    return {
      commands: buildEffectiveShortcuts(settings.shortcuts?.overrides ?? {}, process.platform),
      send_mode: settings.shortcuts?.send_mode ?? "enter",
      conflicts: findShortcutConflicts(settings.shortcuts?.overrides ?? {}, process.platform),
    };
  });

  ipcMain.handle(
    "settings:setShortcuts",
    async (_e, payload: { overrides?: unknown; send_mode?: unknown }) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("快捷键载荷不合法");
      }
      const validated = validateShortcutOverrides(payload.overrides ?? {});
      if (!validated.ok) throw new Error(validated.reason);
      const sendMode = payload.send_mode ?? "enter";
      if (sendMode !== "enter" && sendMode !== "modifier_enter") {
        throw new Error(`非法发送方式：${String(sendMode)}`);
      }
      for (const [commandId, keys] of Object.entries(validated.value)) {
        if (keys === null) continue;
        if (isReservedKeyCombo(keys, process.platform)) {
          const display = keyComboDisplayParts(keys, process.platform).join("+");
          throw new Error(`键位为系统保留组合：${commandId} = ${display}`);
        }
      }
      // 冲突判定基于完整最终生效表，不只比较本次 override
      const conflicts = findShortcutConflicts(validated.value, process.platform);
      if (conflicts.length > 0) {
        const detail = conflicts
          .map((conflict) => {
            const display = keyComboDisplayParts(conflict.keys, process.platform).join("+");
            return `${display}（${conflict.commandIds.join("、")}）`;
          })
          .join("；");
        throw new Error(`快捷键冲突：${detail}`);
      }
      saveDeviceSettings(dataRoot(), {
        shortcuts: { overrides: validated.value, send_mode: sendMode },
      });
      return {
        commands: buildEffectiveShortcuts(validated.value, process.platform),
        send_mode: sendMode,
        conflicts: [],
      };
    },
  );

  ipcMain.handle("settings:resetShortcuts", async () => {
    saveDeviceSettings(dataRoot(), { shortcuts: { overrides: {} } });
    return {
      commands: buildEffectiveShortcuts({}, process.platform),
      send_mode: loadDeviceSettings(dataRoot()).settings.shortcuts?.send_mode ?? "enter",
      conflicts: [],
    };
  });

  ipcMain.handle("settings:resetShortcut", async (_e, commandId: unknown) => {
    if (typeof commandId !== "string") throw new Error("命令 ID 须为字符串");
    const overrides = { ...currentOverrides() };
    delete overrides[commandId];
    saveDeviceSettings(dataRoot(), { shortcuts: { overrides } });
    return {
      commands: buildEffectiveShortcuts(overrides, process.platform),
      conflicts: findShortcutConflicts(overrides, process.platform),
    };
  });

  // —— 通知（US-CLI-57）——
  ipcMain.handle("settings:getNotifications", async () => readNotificationSettings());

  ipcMain.handle(
    "settings:setNotifications",
    async (
      _e,
      payload: { enabled?: unknown; enabled_types?: unknown; dnd_window?: unknown },
    ) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("通知载荷不合法");
      }
      const patch: Parameters<typeof saveDeviceSettings>[1] = {};
      if (payload.enabled !== undefined) {
        if (typeof payload.enabled !== "boolean") throw new Error("通知总开关须为布尔值");
        patch.notifications = { ...(patch.notifications ?? {}), enabled: payload.enabled };
      }
      if (payload.enabled_types !== undefined) {
        if (!Array.isArray(payload.enabled_types)) throw new Error("通知类型须为数组");
        patch.notifications = {
          ...(patch.notifications ?? {}),
          enabled_types: payload.enabled_types as never,
        };
      }
      if (payload.dnd_window !== undefined) {
        patch.notifications = {
          ...(patch.notifications ?? {}),
          dnd_window: payload.dnd_window as never,
        };
      }
      saveDeviceSettings(dataRoot(), patch);
      return readNotificationSettings();
    },
  );

  ipcMain.handle("settings:testNotification", async () => {
    const result = testNotification(activeAccountId());
    return {
      delivered: result.delivered,
      ...(result.delivered ? {} : { reason: result.reason }),
    };
  });

  // —— 本地数据（US-CLI-52；§11.18.6）——
  ipcMain.handle("settings:getLocalData", async () => {
    const kernel = await readKernelOccupancy();
    return readLocalDataView(kernel);
  });

  ipcMain.handle(
    "settings:clearLocalData",
    async (event, payload: { kind?: unknown; confirmed?: unknown }) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("清理载荷不合法");
      }
      const kind = payload.kind;
      if (typeof kind !== "string" || !(LOCAL_DATA_KINDS as readonly string[]).includes(kind)) {
        throw new Error(`非法清理类别：${String(kind)}`);
      }
      if (payload.confirmed !== true) {
        throw new Error("清理须显式确认");
      }
      if (kind === "account") {
        const accountId = activeAccountId();
        if (accountId === null) throw new Error("未登录账号");
        const win = BrowserWindow.fromWebContents(event.sender);
        return clearAccountData(accountId, {
          exitSummary: () => {
            const request = {
              request_id: newExitRequestId(),
              window_id: win?.id ?? -1,
              account_id: currentExitAccount(),
            };
            return requestExitSummary(win, request);
          },
        });
      }
      const kernel = await readKernelOccupancy();
      return clearCategory(kind as "cache" | "temporary" | "history_logs", kernel);
    },
  );

  ipcMain.handle("settings:getLocalDataClear", async () => getClearOperation());

  ipcMain.handle(
    "settings:continueLocalDataClear",
    async (_e, payload: { operation_id?: unknown }) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("继续清除载荷不合法");
      }
      const operationId = payload.operation_id;
      if (typeof operationId !== "string" || operationId === "") {
        throw new Error("操作 ID 非法");
      }
      return continueClearOperation(operationId);
    },
  );

  ipcMain.handle(
    "settings:stopLocalDataClear",
    async (_e, payload: { operation_id?: unknown; confirmed?: unknown }) => {
      if (typeof payload !== "object" || payload === null) {
        throw new Error("停止清除载荷不合法");
      }
      const operationId = payload.operation_id;
      if (typeof operationId !== "string" || operationId === "") {
        throw new Error("操作 ID 非法");
      }
      if (payload.confirmed !== true) {
        throw new Error("停止清除须显式确认");
      }
      return stopClearOperation(operationId);
    },
  );
}
