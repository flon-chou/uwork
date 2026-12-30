/**
 * 定时任务界面文案（client-ui §128–§130）。
 * 界面零技术词：只出现人读计划与状态词，不出现内部术语与字段名。
 */

import { parseTimestamp } from "../format/datetime";
import type { AutomationOccurrenceStatus, AutomationTaskView } from "../api";
import type { PlanKind, PlanProblem } from "../pages/automation/scheduleDraft";

/** 「在对话中创建」预填引导语（software-design §10.12；只填入不发送）。 */
export const AUTOMATION_GUIDE_TEXT =
  "我想创建一个定时任务。和我聊聊想自动完成什么、何时运行，再和我确认任务名称、指令、运行时间和工作空间，确认后帮我创建。";

export const AUTOMATION_COPY = {
  title: "定时任务",
  newTask: "新建定时任务",
  createBlank: "空白创建",
  createFromTemplate: "从模板创建",
  createInChat: "在对话中创建",
  empty: "还没有定时任务",
  retry: "重试",
  technicalDetail: "技术详情",
  edit: "编辑",
  history: "执行记录",
  delete: "删除",
  enabled: "已启用",
  paused: "已暂停",
  noNextRun: "暂无后续执行",
  nextRun: "下次执行",
  deletedSection: "已删除",
  deletedHint: "已删除的任务不再执行，历史执行记录仍可查看。",
  deleteTitle: "删除定时任务？",
  deleteDescription: "删除后任务不再执行，历史执行记录与会话仍保留，可在页面底部「已删除」中查看。",
  deleteConfirm: "删除",
  cancel: "取消",
  // 创建/编辑弹窗
  createTitle: "新建定时任务",
  editTitle: "编辑定时任务",
  nameLabel: "任务名称",
  namePlaceholder: "例如：每日公文摘要",
  promptLabel: "任务指令",
  promptPlaceholder: "写清楚每次运行要完成什么",
  planLabel: "运行时间",
  spaceLabel: "工作空间",
  spacePlaceholder: "选择工作空间",
  archivedSpaceTag: "已归档",
  archivedSpaceUnknown: "原工作空间",
  archivedSpaceNote: "原工作空间已归档，保存时保持不变；如需更换请选择其他工作空间。",
  enabledLabel: "启用",
  enabledHint: "关闭后任务保留，但不会执行。",
  timeLabel: "时间",
  weekdayLabel: "星期",
  dayOfMonthLabel: "每月几号",
  hoursLabel: "间隔小时数",
  dateLabel: "日期",
  onceTimeLabel: "时间",
  save: "保存",
  keepCurrentPlan: "当前运行时间不在可选范围内，重新选择后才会改动。",
  // 模板页
  templateTitle: "从模板添加",
  templateBack: "返回定时任务",
  templateEmpty: "暂时没有可用的模板",
  // 执行记录抽屉
  historyTitle: "执行记录",
  historyEmpty: "还没有执行记录",
  loadMore: "加载更多",
  plannedAt: "计划时间",
  duration: "耗时",
  queued: "排队",
  credits: "消耗积分",
  summary: "结论",
  failure: "失败原因",
  rerun: "补跑一次",
  rerunDone: "已补跑一次",
  rerunPending: "补跑中",
  openSession: "打开原会话",
  partialDueToCredit: "积分不足，已提前收尾",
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
  promptRequired: "请填写任务指令。",
  planRequired: "请选择运行时间。",
  spaceRequired: "请选择工作空间。",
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

/** 卡片状态行：已启用／已暂停＋下次执行时间（按本机时区）。 */
export function taskStateText(task: AutomationTaskView): string {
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

export function missedCountText(count: number): string {
  return `合并了 ${count} 次错过`;
}

export function occurrenceTotalText(total: number): string {
  return `共 ${total} 条记录`;
}
