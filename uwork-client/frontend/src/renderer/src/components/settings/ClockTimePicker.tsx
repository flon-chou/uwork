import { DatePicker } from "antd";
import { useId } from "react";
import { parseClock } from "../../../../shared/basic-settings";

/**
 * 原生 Date 生成配置：antd TimePicker 默认绑定 dayjs，但渲染层不允许新增直接运行时依赖
 * （dayjs 仅为 antd 传递依赖，pnpm 下不可从应用源码解析），故用 antd 公开的
 * DatePicker.generatePicker 装配同一 TimePicker 组件，只用 HH:mm 所需能力。
 */
const pad = (value: number) => String(value).padStart(2, "0");

function update(date: Date, mutate: (next: Date) => void): Date {
  const next = new Date(date.getTime());
  mutate(next);
  return next;
}

function formatClockDate(date: Date, format: string): string {
  return format
    .replace(/YYYY/g, String(date.getFullYear()))
    .replace(/MM/g, pad(date.getMonth() + 1))
    .replace(/DD/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()));
}

function parseClockText(text: string): Date | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

const nativeDateGenerateConfig = {
  getWeekDay: (value: Date) => value.getDay(),
  getMillisecond: (value: Date) => value.getMilliseconds(),
  getSecond: (value: Date) => value.getSeconds(),
  getMinute: (value: Date) => value.getMinutes(),
  getHour: (value: Date) => value.getHours(),
  getDate: (value: Date) => value.getDate(),
  getMonth: (value: Date) => value.getMonth(),
  getYear: (value: Date) => value.getFullYear(),
  getNow: () => new Date(),
  getFixedDate: (fixed: string) => new Date(fixed),
  getEndDate: (value: Date) => update(value, (next) => {
    next.setMonth(next.getMonth() + 1, 0);
    next.setHours(23, 59, 59, 999);
  }),
  addYear: (value: Date, diff: number) => update(value, (next) => {
    next.setFullYear(next.getFullYear() + diff);
  }),
  addMonth: (value: Date, diff: number) => update(value, (next) => {
    next.setMonth(next.getMonth() + diff);
  }),
  addDate: (value: Date, diff: number) => update(value, (next) => {
    next.setDate(next.getDate() + diff);
  }),
  setYear: (value: Date, year: number) => update(value, (next) => {
    next.setFullYear(year);
  }),
  setMonth: (value: Date, month: number) => update(value, (next) => {
    next.setMonth(month);
  }),
  setDate: (value: Date, date: number) => update(value, (next) => {
    next.setDate(date);
  }),
  setHour: (value: Date, hour: number) => update(value, (next) => {
    next.setHours(hour);
  }),
  setMinute: (value: Date, minute: number) => update(value, (next) => {
    next.setMinutes(minute);
  }),
  setSecond: (value: Date, second: number) => update(value, (next) => {
    next.setSeconds(second);
  }),
  setMillisecond: (value: Date, millisecond: number) => update(value, (next) => {
    next.setMilliseconds(millisecond);
  }),
  isAfter: (date1: Date, date2: Date) => date1.getTime() > date2.getTime(),
  isValidate: (value: Date) => value instanceof Date && !Number.isNaN(value.getTime()),
  locale: {
    getWeekFirstDay: () => 1,
    getWeekFirstDate: (_locale: string, value: Date) => value,
    getWeek: () => 1,
    format: (_locale: string, date: Date, format: string) => formatClockDate(date, format),
    parse: (_locale: string, text: string, _formats: string[]) => parseClockText(text),
    getShortWeekDays: () => ["一", "二", "三", "四", "五", "六", "日"],
    getShortMonths: () => [
      "1月", "2月", "3月", "4月", "5月", "6月",
      "7月", "8月", "9月", "10月", "11月", "12月",
    ],
  },
};

const NativeTimePicker = DatePicker.generatePicker(nativeDateGenerateConfig).TimePicker;

function toClockDate(clock: string): Date | null {
  const minutes = parseClock(clock);
  if (minutes === null) return null;
  const date = new Date();
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return date;
}

function fromClockDate(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ClockTimePicker({ label, value, disabled = false, onChange }: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange: (next: string) => void;
}) {
  const autoId = useId();
  const valueDate = toClockDate(value);
  return (
    <>
      <label className="uw-visually-hidden" htmlFor={autoId}>{label}</label>
      <NativeTimePicker
        id={autoId}
        aria-label={label}
        className="uw-settings-time"
        format="HH:mm"
        minuteStep={1}
        value={valueDate}
        disabled={disabled}
        allowClear={false}
        needConfirm={false}
        onChange={(next: Date | null) => {
          if (next !== null) onChange(fromClockDate(next));
        }}
      />
    </>
  );
}
