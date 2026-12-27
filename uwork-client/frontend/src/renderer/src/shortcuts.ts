/**
 * 快捷键命令分发（US-CLI-202；§11.18.3）。
 *
 * 主文档只有一处命令分发：匹配 exact 修饰键、defaultPrevented、组字与 repeat；
 * 命令不可执行时不抢按键。命令清单与键位来自设备设置（主进程唯一真源），
 * 这里只做「事件 → 命令 ID」的匹配，不自建第二份默认键表。
 */

import { useEffect } from "react";
import { eventMatchesCombo, isMacPlatform, parseKeyCombo, resolveModifiers } from "../../shared/basic-settings";

/** 跨组件命令事件（命令归属其他组件时由外壳转发）。 */
export const SHORTCUT_EVENT = "uw:shortcut";

export type ShortcutCommandHandler = (commandId: string) => void;

/** 发送命令事件（外壳→其他组件）。 */
export function emitShortcut(commandId: string): void {
  window.dispatchEvent(new CustomEvent(SHORTCUT_EVENT, { detail: commandId }));
}

/** 订阅命令事件。 */
export function onShortcut(handler: ShortcutCommandHandler): () => void {
  const listener = (event: Event): void => {
    const detail = (event as CustomEvent<string>).detail;
    if (typeof detail === "string") handler(detail);
  };
  window.addEventListener(SHORTCUT_EVENT, listener);
  return () => window.removeEventListener(SHORTCUT_EVENT, listener);
}

const commandAvailability = new Map<string, Set<() => boolean>>();

/** 登记命令可执行性（命令归属组件挂载时登记；不可执行时不拦截按键）。 */
export function registerCommandAvailability(commandId: string, check: () => boolean): () => void {
  const checks = commandAvailability.get(commandId) ?? new Set<() => boolean>();
  checks.add(check);
  commandAvailability.set(commandId, checks);
  return () => {
    checks.delete(check);
    if (checks.size === 0) commandAvailability.delete(commandId);
  };
}

/** 命令当前是否可执行（未登记守卫＝可执行）。 */
export function isCommandAvailable(commandId: string): boolean {
  const checks = commandAvailability.get(commandId);
  if (checks === undefined) return true;
  for (const check of checks) {
    if (!check()) return false;
  }
  return true;
}

/** 事件是否可被命令消费（组字、已处理、连发不抢、弹窗内先由其自身处理）。 */
export function isDispatchable(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false;
  if (event.isComposing) return false;
  if (event.repeat) return false;
  const target = event.target;
  if (target instanceof Element && target.closest('[role="dialog"], .ant-modal-root') !== null) {
    return false;
  }
  return true;
}

export interface ShortcutDispatcherOptions {
  platform?: string;
  canExecute?: (commandId: string) => boolean;
}

/**
 * 建立唯一命令分发器。
 *
 * @param bindings 命令 ID → 键串（null＝禁用）；来自主进程最终生效表
 * @param onCommand 命令执行回调
 */
export function createShortcutDispatcher(
  bindings: Record<string, string | null>,
  onCommand: ShortcutCommandHandler,
  options?: ShortcutDispatcherOptions,
): (event: KeyboardEvent) => void {
  const platform = options?.platform ?? (isMacPlatform() ? "darwin" : "win32");
  return (event: KeyboardEvent): void => {
    if (!isDispatchable(event)) return;
    for (const [commandId, keys] of Object.entries(bindings)) {
      if (keys === null) continue;
      if (!eventMatchesCombo(event, keys, platform)) continue;
      if (options?.canExecute !== undefined && !options.canExecute(commandId)) return;
      event.preventDefault();
      onCommand(commandId);
      return;
    }
  };
}

export interface MonacoKeyApi {
  KeyMod: Record<string, number>;
  KeyCode: Record<string, number>;
}

const MONACO_KEY_NAMES: Record<string, string> = {
  ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "'": "Quote",
  "`": "Backquote", "[": "BracketLeft", "]": "BracketRight", "-": "Minus", "=": "Equal",
  "\\": "Backslash", Escape: "Escape", Enter: "Enter", Space: "Space", Tab: "Tab",
  Backspace: "Backspace", Delete: "Delete", ArrowUp: "UpArrow", ArrowDown: "DownArrow",
  ArrowLeft: "LeftArrow", ArrowRight: "RightArrow", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown",
};

/** 键串 → Monaco addAction keybinding（公开 API 常量；非法键串返回 null）。 */
export function monacoKeybindingOf(
  api: MonacoKeyApi,
  combo: string | null,
  platform?: string,
): number | null {
  if (combo === null) return null;
  const parsed = parseKeyCombo(combo);
  if (parsed === null) return null;
  const targetPlatform = platform ?? (isMacPlatform() ? "darwin" : "win32");
  const resolved = resolveModifiers(parsed, targetPlatform);
  const named = MONACO_KEY_NAMES[resolved.key] ?? (
    resolved.key.length === 1 && /[A-Z0-9]/.test(resolved.key)
      ? (/[0-9]/.test(resolved.key) ? `Digit${resolved.key}` : `Key${resolved.key}`)
      : resolved.key
  );
  const keyCode = api.KeyCode[named];
  if (typeof keyCode !== "number") return null;
  let binding = keyCode;
  if (resolved.modifiers.includes("Meta")) binding |= api.KeyMod.CtrlCmd;
  if (resolved.modifiers.includes("Control")) {
    if (targetPlatform === "darwin") {
      const winCtrl = api.KeyMod.WinCtrl;
      binding |= typeof winCtrl === "number" ? winCtrl : api.KeyMod.CtrlCmd;
    } else {
      binding |= api.KeyMod.CtrlCmd;
    }
  }
  if (resolved.modifiers.includes("Alt")) binding |= api.KeyMod.Alt;
  if (resolved.modifiers.includes("Shift")) binding |= api.KeyMod.Shift;
  return binding;
}

/** 订阅快捷键命令（组件级使用；键位来自主进程最终生效表）。 */
export function useShortcutCommands(
  bindings: Record<string, string | null>,
  onCommand: ShortcutCommandHandler,
): void {
  useEffect(() => {
    const dispatcher = createShortcutDispatcher(bindings, onCommand);
    window.addEventListener("keydown", dispatcher);
    return () => window.removeEventListener("keydown", dispatcher);
  }, [bindings, onCommand]);
}
