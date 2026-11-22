/**
 * 外观状态（T-d07）：三选一（light/dark/system）即时生效——变更即更新 store 并经
 * settings.setAppearance IPC 持久化（settings.device.json，无需重启）。
 * 形制沿 authStore（手写外部 store＋useSyncExternalStore）。
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { effectiveAppearance, type AppearanceMode, type EffectiveAppearance } from "./theme";

let mode: AppearanceMode = "system";
const listeners = new Set<() => void>();

export const appearanceStore = {
  get(): AppearanceMode {
    return mode;
  },
  set(next: AppearanceMode): void {
    mode = next;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useAppearanceMode(): AppearanceMode {
  return useSyncExternalStore(
    (fn) => appearanceStore.subscribe(fn),
    () => appearanceStore.get(),
  );
}

/** 有效主题（store 选择＋OS 偏好解析；系统外观变化即时重算——matchMedia 监听）。 */
export function useEffectiveAppearance(): EffectiveAppearance {
  const current = useAppearanceMode();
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
  if (current === "system") return prefersDark ? "dark" : "light";
  return current;
}

export { effectiveAppearance };
export type { AppearanceMode } from "./theme";
