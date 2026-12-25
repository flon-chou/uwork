/**
 * 系统通知服务（US-CLI-57；§11.18.4）。
 *
 * 单一投递入口：所有生产事实（会话终态、能力操作终态、更新结果、专家版本变化、
 * 积分/套餐到期与归零）都经 deliver() 投递，开关、分类、免打扰与去重只此一处。
 *
 * 去重状态落账号 `notification-state.json`（§1.3）：只存事件键/版本/日期窗，
 * 不存标题、正文或凭据；随账号本地数据清除。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BrowserWindow, Notification } from "electron";
import { loadDeviceSettings } from "./settings";
import { accountDir, dataRoot } from "./paths";
import { appIconImage } from "./app-icon";
import {
  NOTIFICATION_TYPES,
  isWithinDndWindow,
  type NotificationType,
} from "../shared/basic-settings";

export const NOTIFICATION_STATE_FILE = "notification-state.json";
/** 去重状态保留天数（超期条目不再参与判重）。 */
const RETAIN_DAYS = 30;

export interface NotificationEvent {
  type: NotificationType;
  /** 去重事件键：事件类型＋对象 ID＋版本或日期窗 */
  key: string;
  title: string;
  body?: string;
  /** 点击回调（将来事件：调用方自行校验归属） */
  onClick?: () => void;
}

export type DeliveryReason =
  | "disabled"
  | "type_off"
  | "dnd"
  | "duplicate"
  | "unsupported"
  | "no_state"
  | "state_failed"
  | "foreground";

export type DeliveryResult =
  | { delivered: true }
  | { delivered: false; reason: DeliveryReason };

interface NotificationState {
  version: number;
  processed: Record<string, string>;
}

function statePath(accountId: string): string {
  return path.join(accountDir(accountId), NOTIFICATION_STATE_FILE);
}

function readState(accountId: string): NotificationState {
  const file = statePath(accountId);
  if (!existsSync(file)) return { version: 1, processed: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const processed = typeof parsed.processed === "object" && parsed.processed !== null
      ? (parsed.processed as Record<string, unknown>)
      : {};
    const entries: Record<string, string> = {};
    for (const [key, value] of Object.entries(processed)) {
      if (typeof value === "string") entries[key] = value;
    }
    return { version: 1, processed: entries };
  } catch {
    return { version: 1, processed: {} };
  }
}

/** 去重状态写失败不伪称已投递，但也不阻断业务状态与读取。 */
function writeState(accountId: string, state: NotificationState): boolean {
  try {
    const dir = accountDir(accountId);
    mkdirSync(dir, { recursive: true });
    const target = statePath(accountId);
    const temp = path.join(dir, `.${NOTIFICATION_STATE_FILE}.tmp-${process.pid}`);
    writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameSync(temp, target);
    return true;
  } catch {
    return false;
  }
}

/** 过期条目裁剪：只保留最近 RETAIN_DAYS 天。 */
function prune(state: NotificationState, now: Date): NotificationState {
  const threshold = now.getTime() - RETAIN_DAYS * 24 * 60 * 60 * 1000;
  const kept: Record<string, string> = {};
  for (const [key, at] of Object.entries(state.processed)) {
    const parsed = Date.parse(at);
    if (Number.isNaN(parsed)) continue;
    if (parsed >= threshold) kept[key] = at;
  }
  return { version: state.version, processed: kept };
}

export interface NotificationSettingsView {
  enabled: boolean;
  enabled_types: NotificationType[];
  dnd_window: { start: string; end: string } | null;
  supported: boolean;
}

/** 读取通知配置（每次投递读当前成功值，不缓存）。 */
export function readNotificationSettings(): NotificationSettingsView {
  const { settings } = loadDeviceSettings(dataRoot());
  const domain = settings.notifications ?? {};
  return {
    enabled: domain.enabled !== false,
    enabled_types: domain.enabled_types ?? [...NOTIFICATION_TYPES],
    dnd_window: domain.dnd_window ?? null,
    supported: Notification.isSupported(),
  };
}

/** 投递判定（纯逻辑，便于定向测试）：返回是否应当投递及原因。 */
export function shouldDeliver(
  settings: NotificationSettingsView,
  type: NotificationType,
  alreadyProcessed: boolean,
  now: Date,
): { deliver: boolean; reason?: DeliveryReason } {
  if (alreadyProcessed) return { deliver: false, reason: "duplicate" };
  if (!settings.enabled) return { deliver: false, reason: "disabled" };
  if (!settings.enabled_types.includes(type)) return { deliver: false, reason: "type_off" };
  if (isWithinDndWindow(settings.dnd_window, now)) return { deliver: false, reason: "dnd" };
  return { deliver: true };
}

/**
 * 唯一投递入口。
 *
 * 关闭/免打扰/类型关闭时**记录已处理而不发送**（重新打开不补历史）；
 * 重复事件按持久键跳过；系统不支持时不投递。
 */
/** 已创建的系統通知（归属失效时统一关闭；§11.18.4 所有权边界）。 */
const createdNotifications = new Set<Notification>();

/** 关闭并释放已创建的系统通知（账号归属失效时调用）。 */
export function closeCreatedNotifications(): void {
  for (const notification of [...createdNotifications]) {
    createdNotifications.delete(notification);
    try {
      notification.close();
    } catch {
      // 平台不支持 close 时忽略：click 仍有归属校验兜底
    }
  }
}

export function deliver(
  accountId: string | null,
  event: NotificationEvent,
): DeliveryResult {
  const settings = readNotificationSettings();
  const now = new Date();
  const state = accountId === null ? null : prune(readState(accountId), now);
  const alreadyProcessed = state !== null && state.processed[event.key] !== undefined;
  const decision = shouldDeliver(settings, event.type, alreadyProcessed, now);

  let stateWritten = true;
  if (state !== null && accountId !== null) {
    state.processed[event.key] = now.toISOString();
    stateWritten = writeState(accountId, state);
  }
  if (!decision.deliver) {
    return { delivered: false, reason: decision.reason ?? "disabled" };
  }
  if (!stateWritten) {
    return { delivered: false, reason: "state_failed" };
  }
  if (!Notification.isSupported()) {
    return { delivered: false, reason: "unsupported" };
  }
  const notification = new Notification({
    title: event.title,
    body: event.body ?? "",
    // macOS 通知图标取应用图标，不接受覆盖；其余平台显式带品牌标识
    ...(process.platform === "darwin" ? {} : { icon: appIconImage() }),
  });
  createdNotifications.add(notification);
  notification.on("close", () => {
    createdNotifications.delete(notification);
  });
  notification.on("click", () => {
    createdNotifications.delete(notification);
    event.onClick?.();
  });
  notification.show();
  return { delivered: true };
}

/** 是否有可见且聚焦的应用窗口（前台操作反馈优先，不重复系统通知）。 */
export function anyWindowFocused(): boolean {
  try {
    return BrowserWindow.getAllWindows().some(
      (win) => !win.isDestroyed() && win.isVisible() && win.isFocused(),
    );
  } catch {
    return false;
  }
}

/**
 * 后台事件投递：窗口可见聚焦时仅记录已处理（前台已有操作反馈），
 * 窗口隐藏/最小化/失焦时走系统通知。
 */
export function deliverBackgroundEvent(
  accountId: string | null,
  event: NotificationEvent,
): DeliveryResult {
  if (accountId !== null && anyWindowFocused()) {
    markNotificationProcessed(accountId, event.key);
    return { delivered: false, reason: "foreground" };
  }
  return deliver(accountId, event);
}

/** 仅登记已处理键（首次基线建账，不投递也不留正文）。 */
export function markNotificationProcessed(accountId: string, key: string): boolean {
  const now = new Date();
  const state = prune(readState(accountId), now);
  state.processed[key] = now.toISOString();
  return writeState(accountId, state);
}

/** 清除账号通知去重状态（随账号本地数据清除；直接删除，不留 .removed 残留）。 */
export function clearNotificationState(accountId: string): void {
  const file = statePath(accountId);
  try {
    rmSync(file, { force: true });
    rmSync(`${file}.removed`, { force: true });
    const dir = path.dirname(file);
    if (existsSync(dir)) {
      for (const entry of readdirSync(dir)) {
        if (entry.startsWith(`.${NOTIFICATION_STATE_FILE}.tmp-`)) {
          rmSync(path.join(dir, entry), { force: true });
        }
      }
    }
  } catch {
    // 失败不抛：状态残留只会多去重一次，不影响业务；由账号清除结果计数
  }
}

/** 测试通知：与真实投递同链（受同一开关与免打扰约束，不绕过）。 */
export function testNotification(accountId: string | null): DeliveryResult {
  return deliver(accountId, {
    type: "task_completed",
    key: `test:${Date.now()}`,
    title: "UWork 通知测试",
    body: "这是一条来自 UWork 的测试通知。",
  });
}
