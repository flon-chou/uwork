/** 聊天块层的共享上下文与终态判定（避免 blocks 内模块互相循环引用）。 */

import { createContext } from "react";

/** 编辑锁定上下文：编辑流/恢复态期间禁用用户消息「重新编辑」与终态重发入口（§9.1；值＝是否锁定）。 */
export const EditGateContext = createContext(false);

/** 终态生命周期闭集（§11.17.8）：终态后不再接受进行中 lifecycle 与活动指示。 */
const TERMINAL_LIFECYCLES: ReadonlySet<string> = new Set([
  "completed", "interrupted", "stopped", "error", "admission_rejected", "expired",
]);

/** 终态口径（供 Chat.tsx 折叠规则/轮询判定共用）。 */
export function isTerminalLifecycle(lifecycle: string): boolean {
  return TERMINAL_LIFECYCLES.has(lifecycle);
}
