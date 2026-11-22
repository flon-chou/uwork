/**
 * 在线状态管理（T-d09；US-CLI-49）：navigator.onLine＋online/offline 事件驱动；
 * 断网语义＝积分余额/专家定义需联网校验不可得，本地已装能力可见可管理，
 * 账号级启停变更断网暂存标注未同步（§3.11.1 契约，T-b04/T-c01 挂接）。
 */

import { useSyncExternalStore } from "react";

let online = typeof navigator !== "undefined" ? navigator.onLine : true;
const listeners = new Set<() => void>();

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    online = true;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener("offline", () => {
    online = false;
    listeners.forEach((fn) => fn());
  });
}

/** 测试注入：直接设置在线态并派发事件。 */
export function _setOnlineForTest(next: boolean): void {
  online = next;
  listeners.forEach((fn) => fn());
}

export const onlineStore = {
  get(): boolean {
    return online;
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useOnline(): boolean {
  return useSyncExternalStore(
    (fn) => onlineStore.subscribe(fn),
    () => onlineStore.get(),
  );
}
