/**
 * 定时任务界面文案（client-ui §128–§130）。
 * 界面零技术词：不出现 cron、表达式、调度器、触发器、提示词等内部词。
 */

import { parseTimestamp } from "../format/datetime";
import type { AutomationOccurrenceStatus, AutomationTaskView } from "../api";
import type { PlanKind, PlanProblem } from "../pages/automation/scheduleDraft";

/** 「在会话中创建」预填引导语（software-design §10.12；只填入不发送）。 */
export const AUTOMATION_GUIDE_TEXT =
  "我想创建一个定时任务。和我聊聊想自动完成什么、何时运行，再和我确认任务名称、指令、运行时间和工作空间，确认后帮我创建。";

export const AUTOMATION_COPY = {
  title: "定时任务",
  newTask: "新建定时任务",
  refresh: "刷新",
  createBlank: "空白创建",
  createFromTemplate: "从模板创建",
  createInChat: "在会话中创建",
  tabTasks: "定时任务",
  tabTemplates: "模板",
  tabRuns: "执行记录",
  searchPlaceholder: "搜索定时任务",
  filterAll: "全部",
  filterEnabled: "已启用",
  filterPaused: "已暂停",
  filterExpired: "已到期",
  sortUpdated: "最近更新",
  sortCreated: "最近创建",
  sortNextDue: "下次执行",
  empty: "还没有定时任务",
  emptyFiltered: "没有匹配的定时任务",
  clearFilters: "清除筛选",
  retry: "重试",
  technicalDetail: "技术详情",
  edit: "编辑",
  history: "执行记录",
  delete: "删除",
  enabled: "已启用",
  paused: "已暂停",
  expired: "已到期",
  noNextRun: "暂无后续执行",
  nextRun: "下次执行",
  deletedSection: "已删除",
  deletedHint: "已删除的任务不再执行，历史执行记录仍可查看。",
  deleteTitle: "删除定时任务？",
  deleteDescription: "删除后任务不再执行，历史执行记录与会话仍保留，可在页面底部「已删除」中查看。",
  deleteConfirm: "删除",
  cancel: "取消",
  createTitle: "新建定时任务",
  editTitle: "编辑定时任务",
  nameLabel: "任务名称",
  namePlaceholder: "例如：每日公文摘要",
  promptLabel: "任务指令",
  promptPlaceholder: "#目标\n你希望到点后自动完成什么？\n#上下文\n面向谁？有哪些约束？\n#步骤\n1. …\n2. …",
  planLabel: "计划时间",
  timeLabel: "时间",
  weekdayLabel: "星期",
  dayOfMonthLabel: "每月几号",
  hoursLabel: "间隔小时数",
  dateLabel: "日期",
  onceTimeLabel: "时间",
  timezoneLabel: "时区",
  expiryLabel: "设置到期日期",
  expiryDateLabel: "到期日期",
  expiryHint: "到期后自动暂停，不再创建新的执行",
  outputLabel: "任务输出",
  outputIndependent: "独立任务输出",
  outputIndependentHint: "每次执行新建独立会话",
  outputMerged: "合并任务输出",
  outputMergedHint: "同一任务的执行写入同一会话",
  authLabel: "执行授权",
  authOnHint: "无人值守运行：任务触发后直接调用工具执行，自动放行工作目录内写入",
  authOffHint: "关闭后沿用账号默认权限档",
  modelDefault: "账号默认模型",
  enabledLabel: "启用",
  enabledHint: "关闭后任务保留，但不会执行",
  archivedSpaceTag: "已归档",
  archivedSpaceUnknown: "原工作空间",
  archivedSpaceNote: "原工作空间已归档，保存保持不变",
  keepCurrentPlan: "当前运行时间不在可选范围内，重新选择后才会改动。",
  save: "保存",
  create: "创建",
  noChanges: "没有修改",
  templateEmpty: "暂时没有可用的模板",
  loadMore: "加载更多",
  runsEmpty: "还没有执行记录",
  allTasks: "全部任务",
  allStatuses: "全部状态",
  groupDay: "按天",
  groupWeek: "按周",
  groupMonth: "按月",
  plannedAt: "计划时间",
  duration: "耗时",
  queued: "排队",
  credits: "消耗积分",
  summary: "结论",
  failure: "失败原因",
  rerun: "补跑一次",
  rerunDone: "已补跑一次",
  rerunPending: "补跑中",
  partialDueToCredit: "积分不足，已提前收尾",
  deletedTaskTag: "已删除任务",
  localTag: "本地",
  keepAwake: "保持本机唤醒",
  keepAwakeHint: "阻止系统休眠，避免错过计划",
} as const;

const PLAN_KIND_LABELS: Record<PlanKind, string> = {
  daily: "每天",
  workday: "工作日",
  weekly: "每周某天",
  monthly: "每月某日",
  interval: "每隔 N 小时",
  once: "指定日期时间",
};

export const PLAN_KIND_OPTIONS = (Object.keys(PLAN_KIND_LABELS) as PlanKind[])
  .map((value) => ({ value, label: PLAN_KIND_LABELS[value] }));

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export const WEEKDAY_OPTIONS = WEEKDAY_LABELS.map((label, value) => ({ value, label }));

const OCCURRENCE_STATUS_LABELS: Record<AutomationOccurrenceStatus, string> = {
  pending: "排队中",
  running: "执行中",
  done: "已完成",
  failed: "失败",
  missed: "已错过",
};

export function occurrenceStatusLabel(status: AutomationOccurrenceStatus): string {
  return OCCURRENCE_STATUS_LABELS[status];
}

const TRIGGER_LABELS: Record<string, string> = {
  scheduled: "按计划触发",
  manual: "手动补跑",
  reconciliation: "错过补记",
};

export function triggerLabel(trigger: string): string {
  return TRIGGER_LABELS[trigger] ?? TRIGGER_LABELS.scheduled;
}

const PLAN_PROBLEM_MESSAGES: Record<PlanProblem, string> = {
  time: "请选择有效的时间。",
  date: "请选择有效的日期和时间。",
  hours: "请填写大于 0 的整数小时数。",
  day: "请填写 1 到 31 之间的日期。",
};

export function planProblemMessage(problem: PlanProblem): string {
  return PLAN_PROBLEM_MESSAGES[problem];
}

export const VALIDATION_COPY = {
  nameRequired: "请填写任务名称。",
  nameTooLong: "任务名称不能超过 80 字。",
  promptRequired: "请填写任务指令。",
  promptTooLong: "任务指令不能超过 8000 字。",
  planRequired: "请选择运行时间。",
  spaceRequired: "请选择工作空间。",
  expiryInvalid: "请选择不早于今天的到期日期。",
} as const;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地时间短格式（不含秒）。 */
export function localMomentText(value: string): string {
  const moment = parseTimestamp(value);
  if (moment === null) return "时间未知";
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())} ${pad(moment.getHours())}:${pad(moment.getMinutes())}`;
}

/** 本地时刻 HH:mm。 */
export function localClockText(value: string): string {
  const moment = parseTimestamp(value);
  if (moment === null) return "--:--";
  return `${pad(moment.getHours())}:${pad(moment.getMinutes())}`;
}

/** 本地时刻 M月D日 HH:mm（同页分组已含日期语义，用于区间描述）。 */
export function localShortMomentText(value: string): string {
  const moment = parseTimestamp(value);
  if (moment === null) return "时间未知";
  return `${moment.getMonth() + 1}月${moment.getDate()}日 ${pad(moment.getHours())}:${pad(moment.getMinutes())}`;
}

/** 本地日期 YYYY-MM-DD。 */
export function localDayText(value: string): string {
  const moment = parseTimestamp(value);
  if (moment === null) return "时间未知";
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

/** 到期日期（存的是到期日次日 00:00，回显为前一日）。 */
export function expiryDateText(value: string): string {
  const moment = parseTimestamp(value);
  if (moment === null) return "";
  const day = new Date(moment.getTime() - 1);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** 到期日期（本地日期）→ 当天结束后（次日 00:00 本地）的 UTC 时刻。 */
export function expiryInstantOf(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const next = new Date(year, month - 1, day + 1, 0, 0, 0, 0);
  return Number.isNaN(next.getTime()) ? null : next.toISOString();
}

export function taskExpired(task: AutomationTaskView): boolean {
  if (task.expires_at === null) return false;
  const expires = parseTimestamp(task.expires_at);
  return expires !== null && expires.getTime() <= Date.now();
}

/** 卡片状态行：已到期／已暂停／已启用＋下次执行时间（按本机时区）。 */
export function taskStateText(task: AutomationTaskView): string {
  if (taskExpired(task)) {
    const day = task.expires_at === null ? "" : expiryDateText(task.expires_at);
    return `${AUTOMATION_COPY.expired} · ${day} 后不再执行`;
  }
  if (!task.enabled) return AUTOMATION_COPY.paused;
  if (task.next_due_at === null) return `${AUTOMATION_COPY.enabled} · ${AUTOMATION_COPY.noNextRun}`;
  return `${AUTOMATION_COPY.enabled} · ${AUTOMATION_COPY.nextRun} ${localMomentText(task.next_due_at)}`;
}

/** 耗时人读（秒/分/小时）。 */
export function durationText(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "—";
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  return `${Math.floor(seconds / 3600)} 小时 ${Math.floor((seconds % 3600) / 60)} 分`;
}

export function creditsText(value: number): string {
  return `${AUTOMATION_COPY.credits} ${Number.isInteger(value) ? value : value.toFixed(2)}`;
}

/** 错过说明：单次不写区间（与行首时刻重复），多次给次数与真正跨点区间。 */
export function missedSummaryText(
  count: number,
  from: string | null,
  to: string | null,
): string {
  const start = from === null ? "" : localShortMomentText(from);
  const end = to === null ? "" : localShortMomentText(to);
  const span = start !== "" && end !== "" && start !== end ? `${start} 至 ${end}` : "";
  if (count <= 1) return span;
  return span === "" ? `错过 ${count} 次` : `错过 ${count} 次，${span}`;
}

export function runsTotalText(total: number): string {
  return `共 ${total} 条`;
}
