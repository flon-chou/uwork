/**
 * 皮肤状态（换肤轴）：形制沿 appearanceStore（手写外部 store＋useSyncExternalStore）。
 * 持久化经 settings.setTheme IPC（settings.device.json appearance.theme）；
 * 恢复在 App 启动路径统一执行（与外观同批，避免首帧错肤）。
 */

import { useSyncExternalStore } from "react";
import { DEFAULT_SKIN_ID, skinById } from "./theme/skins";

let skinId: string = DEFAULT_SKIN_ID;
const listeners = new Set<() => void>();

export const themeStore = {
  get(): string {
    return skinId;
  },
  set(next: string): void {
    skinId = skinById(next).id;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useThemeId(): string {
  return useSyncExternalStore(
    (fn) => themeStore.subscribe(fn),
    () => themeStore.get(),
  );
}