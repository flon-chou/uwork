/**
 * 计划选择器模型 ↔ 内核三型计划的映射（§10.2）。
 * 界面只暴露「每天／工作日／每周某天／每月某日／每隔 N 小时／指定日期时间」六种人读形态；
 * 日历计划带时区（默认本机时区），间隔与单次不需要时区。
 */

import type { AutomationSchedule } from "../../api";

export type PlanKind = "daily" | "workday" | "weekly" | "monthly" | "interval" | "once";

export interface PlanDraft {
  kind: PlanKind;
  /** HH:mm（日历型） */
  time: string;
  /** 0=周日 … 6=周六（每周某天） */
  weekday: number;
  /** 1–31（每月某日） */
  dayOfMonth: number;
  /** 正整数小时（每隔 N 小时） */
  hours: number;
  /** YYYY-MM-DD（指定日期时间） */
  date: string;
  /** HH:mm（指定日期时间） */
  onceTime: string;
  /** IANA 时区（日历型；默认本机时区） */
  timezone: string;
}

export type PlanProblem = "time" | "date" | "hours" | "day";

/** 本机时区（IANA）。 */
export function localZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return typeof zone === "string" && zone !== "" ? zone : "UTC";
}

const COMMON_ZONES = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "UTC",
];

/** 时区选项（本机时区始终在列）。 */
export function timezoneOptions(): { value: string; label: string }[] {
  const local = localZone();
  const zones = COMMON_ZONES.includes(local) ? COMMON_ZONES : [local, ...COMMON_ZONES];
  return zones.map((zone) => ({ value: zone, label: zone }));
}

export function emptyPlan(): PlanDraft {
  return {
    kind: "daily",
    time: "09:00",
    weekday: 1,
    dayOfMonth: 1,
    hours: 6,
    date: "",
    onceTime: "09:00",
    timezone: localZone(),
  };
}

/** 单次模板不预填时间：日期与时间留空，须由用户选择。 */
export function blankOncePlan(): PlanDraft {
  return { ...emptyPlan(), kind: "once", date: "", onceTime: "" };
}

const TIME = /^(\d{1,2}):(\d{2})$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FIELD = /^\d{1,2}$/;

function clock(text: string): { hour: number; minute: number } | null {
  const match = TIME.exec(text.trim());
  if (match === null) return null;
  return clockFields(match[1], match[2]);
}

/** 计划里的时/分各自成段（可能是一位数字），不能拼成 HH:mm 再解析。 */
function clockFields(hour: string, minute: string): { hour: number; minute: number } | null {
  if (!FIELD.test(hour) || !FIELD.test(minute)) return null;
  const value = { hour: Number(hour), minute: Number(minute) };
  if (value.hour > 23 || value.minute > 59) return null;
  return value;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function dateText(moment: Date): string {
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

function timeText(moment: Date): string {
  return `${pad(moment.getHours())}:${pad(moment.getMinutes())}`;
}

function localMoment(date: string, time: string): Date | null {
  const day = DATE.exec(date.trim());
  const moment = clock(time);
  if (day === null || moment === null) return null;
  const year = Number(day[1]);
  const month = Number(day[2]);
  const dayOfMonth = Number(day[3]);
  if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) return null;
  const value = new Date(year, month - 1, dayOfMonth, moment.hour, moment.minute, 0, 0);
  // 非法日期（如 2 月 30 日）会被 Date 顺延，构造后回读校验
  if (Number.isNaN(value.getTime()) || value.getMonth() !== month - 1 || value.getDate() !== dayOfMonth) {
    return null;
  }
  return value;
}

const WEEKDAY_TOKENS: Record<string, number> = {
  "0": 0, "7": 0, sun: 0,
  "1": 1, mon: 1,
  "2": 2, tue: 2,
  "3": 3, wed: 3,
  "4": 4, thu: 4,
  "5": 5, fri: 5,
  "6": 6, sat: 6,
};

const WORKDAY_TOKENS = ["1-5", "mon-fri"];

/** 三型计划 → 选择器草稿；选择器无法表达的形态返回 null（编辑时保留原计划）。 */
export function planFromSchedule(schedule: AutomationSchedule | null): PlanDraft | null {
  if (schedule === null) return null;
  if (schedule.type === "interval") {
    const seconds = schedule.every_seconds;
    if (!Number.isInteger(seconds) || seconds <= 0 || seconds % 3600 !== 0) return null;
    return { ...emptyPlan(), kind: "interval", hours: seconds / 3600 };
  }
  if (schedule.type === "once") {
    const moment = new Date(schedule.at);
    if (Number.isNaN(moment.getTime())) return null;
    return { ...emptyPlan(), kind: "once", date: dateText(moment), onceTime: timeText(moment) };
  }
  const fields = schedule.cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, day, month, weekday] = fields;
  if (month !== "*") return null;
  const moment = clockFields(hour, minute);
  if (moment === null) return null;
  const base = {
    ...emptyPlan(),
    time: `${pad(moment.hour)}:${pad(moment.minute)}`,
    timezone: schedule.timezone ?? localZone(),
  };
  if (day === "*" && weekday === "*") return { ...base, kind: "daily" };
  if (day === "*" && WORKDAY_TOKENS.includes(weekday.toLowerCase())) return { ...base, kind: "workday" };
  if (day === "*" && WEEKDAY_TOKENS[weekday.toLowerCase()] !== undefined) {
    return { ...base, kind: "weekly", weekday: WEEKDAY_TOKENS[weekday.toLowerCase()] };
  }
  if (weekday === "*" && /^\d+$/.test(day)) {
    const dayOfMonth = Number(day);
    if (dayOfMonth < 1 || dayOfMonth > 31) return null;
    return { ...base, kind: "monthly", dayOfMonth };
  }
  return null;
}

/** 选择器草稿 → 三型计划；未填完或取值非法返回 null。 */
export function planToSchedule(plan: PlanDraft): AutomationSchedule | null {
  if (planProblem(plan) !== null) return null;
  if (plan.kind === "interval") return { type: "interval", every_seconds: plan.hours * 3600 };
  if (plan.kind === "once") {
    const moment = localMoment(plan.date, plan.onceTime);
    return moment === null ? null : { type: "once", at: moment.toISOString() };
  }
  const moment = clock(plan.time);
  if (moment === null) return null;
  const base = `${moment.minute} ${moment.hour}`;
  const timezone = plan.timezone.trim() === "" ? localZone() : plan.timezone;
  switch (plan.kind) {
    case "daily":
      return { type: "calendar", cron: `${base} * * *`, timezone };
    case "workday":
      return { type: "calendar", cron: `${base} * * 1-5`, timezone };
    case "weekly":
      return { type: "calendar", cron: `${base} * * ${plan.weekday}`, timezone };
    case "monthly":
      return { type: "calendar", cron: `${base} ${plan.dayOfMonth} * *`, timezone };
  }
}

/** 草稿缺项或取值非法时的原因（供界面给用户语言提示）。 */
export function planProblem(plan: PlanDraft): PlanProblem | null {
  if (plan.kind === "interval") {
    return Number.isInteger(plan.hours) && plan.hours > 0 ? null : "hours";
  }
  if (plan.kind === "once") {
    return localMoment(plan.date, plan.onceTime) === null ? "date" : null;
  }
  if (plan.kind === "monthly") {
    if (!Number.isInteger(plan.dayOfMonth) || plan.dayOfMonth < 1 || plan.dayOfMonth > 31) return "day";
  }
  return clock(plan.time) === null ? "time" : null;
}
