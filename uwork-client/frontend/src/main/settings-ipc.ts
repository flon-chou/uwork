/**
 * 设备级设置 IPC 面（阶段 5 T-d07）：外观三选一的读写通道。
 * settings.ts 保持纯逻辑（可测）；本文件只做 electron 挂接。渲染层零 electron 导入。
 */

import { ipcMain } from "electron";
import { dataRoot } from "./paths";
import { loadDeviceSettings, saveDeviceSettings, type AppearanceMode } from "./settings";

export function registerSettingsIpc(): void {
  ipcMain.handle("settings:getAppearance", async (): Promise<{ mode: AppearanceMode }> => {
    const { settings } = loadDeviceSettings(dataRoot());
    return { mode: settings.appearance.mode };
  });

  ipcMain.handle(
    "settings:setAppearance",
    async (_e, mode: string): Promise<{ mode: AppearanceMode; recovered: boolean }> => {
      if (mode !== "light" && mode !== "dark" && mode !== "system") {
        throw new Error(`非法外观模式：${mode}`);
      }
      saveDeviceSettings(dataRoot(), { appearance: { mode } });
      return { mode, recovered: false };
    },
  );
}
