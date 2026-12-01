/**
 * 外观状态（US-CLI-70 主题库）：选择值即存即用——变更即更新 store 并经
 * settings.setAppearance IPC 持久化（settings.device.json schema v2，无需重启）。
 * store 只保存 selection；OS 明暗变化只影响 system（matchMedia 监听在解析钩子内）。
 * 形制沿 authStore（手写外部 store＋useSyncExternalStore）。
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  DEFAULT_APPEARANCE_FONT_SIZE,
  DEFAULT_APPEARANCE_SELECTION,
  type AppearanceFontSize,
  type AppearanceSelection,
} from "../../shared/appearance";
import { resolveAppearance, type ResolvedAppearance } from "./theme";

let selection: AppearanceSelection = DEFAULT_APPEARANCE_SELECTION;
let fontSize: AppearanceFontSize = DEFAULT_APPEARANCE_FONT_SIZE;
const listeners = new Set<() => void>();

export const appearanceStore = {
  get(): AppearanceSelection {
    return selection;
  },
  set(next: AppearanceSelection): void {
    selection = next;
    listeners.forEach((fn) => fn());
  },
  getFontSize(): AppearanceFontSize {
    return fontSize;
  },
  setFontSize(next: AppearanceFontSize): void {
    fontSize = next;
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

/** 当前字体大小档位（仅对话区消费；根属性同步在 theme/rootSync）。 */
export function useAppearanceFontSize(): AppearanceFontSize {
  return useSyncExternalStore(
    (fn) => appearanceStore.subscribe(fn),
    () => appearanceStore.getFontSize(),
  );
}

/** 解析结果（选择＋OS 偏好 → 主题/明度/壁纸；系统外观变化即时重算）。 */
export function useResolvedAppearance(): ResolvedAppearance {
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
  return resolveAppearance(current, prefersDark);
}
