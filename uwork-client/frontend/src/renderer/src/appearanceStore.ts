/**
 * 外观状态（US-CLI-70 主题库）：选择值即存即用——变更即更新 store 并经
 * settings.setAppearance IPC 持久化（settings.device.json schema v2，无需重启）。
 * store 只保存 selection；明度/壁纸解析见 useResolvedAppearance（批次 2 接线）。
 * 形制沿 authStore（手写外部 store＋useSyncExternalStore）。
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_APPEARANCE_SELECTION,
  resolveAppearanceBrightness,
  type AppearanceSelection,
} from "../../shared/appearance";

let selection: AppearanceSelection = DEFAULT_APPEARANCE_SELECTION;
const listeners = new Set<() => void>();

export const appearanceStore = {
  get(): AppearanceSelection {
    return selection;
  },
  set(next: AppearanceSelection): void {
    selection = next;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

/** 当前外观选择（七值域，含壁纸主题；切换语义＝选哪个立即应用哪个）。 */
export function useAppearanceSelection(): AppearanceSelection {
  return useSyncExternalStore(
    (fn) => appearanceStore.subscribe(fn),
    () => appearanceStore.get(),
  );
}

/** 有效明度（store 选择＋OS 偏好解析；系统外观变化即时重算——matchMedia 监听）。
    过渡期钩子名（批次 2 并入 useResolvedAppearance 后删除）。 */
export function useEffectiveAppearance(): ReturnType<typeof resolveAppearanceBrightness> {
  const current = useAppearanceSelection();
  const [prefersDark, setPrefersDark] = useState(() =>
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return resolveAppearanceBrightness(current, prefersDark);
}
