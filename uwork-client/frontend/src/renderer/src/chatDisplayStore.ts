/**
 * 对话展示偏好（设备级，settings.device.json `chat.expand_running_detail`）：
 * 执行时是否自动展开当前步骤详情，默认关闭；设置页切换即时生效并持久化。
 */

import { useSyncExternalStore } from "react";

let expandRunningDetail = false;
const listeners = new Set<() => void>();

export const chatDisplayStore = {
  getExpandRunningDetail(): boolean {
    return expandRunningDetail;
  },
  setExpandRunningDetail(next: boolean): void {
    if (next === expandRunningDetail) return;
    expandRunningDetail = next;
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export function useExpandRunningDetail(): boolean {
  return useSyncExternalStore(
    (fn) => chatDisplayStore.subscribe(fn),
    () => chatDisplayStore.getExpandRunningDetail(),
  );
}
