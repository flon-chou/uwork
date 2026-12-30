import { DatePicker } from "antd";
import { useId } from "react";

/**
 * 官方 AntD Picker 的原生 Date 适配（不引入 dayjs 直接依赖）：
 * 日期与时间选择器统一走 DatePicker.generatePicker，避免原生 input[type=date/time] 的浏览器样式。
 */
const pad = (value: number) => String(value).padStart(2, "0");

function update(date: Date, mutate: (next: Date) => void): Date {
  const next = new Date(date.getTime());
  mutate(next);
  return next;
}

function formatNativeDate(date: Date, format: string): string {
  const tokens: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    YY: pad(date.getFullYear() % 100),
    MM: pad(date.getMonth() + 1),
    M: String(date.getMonth() + 1),
    DD: pad(date.getDate()),
    D: String(date.getDate()),
    HH: pad(date.getHours()),
    H: String(date.getHours()),
    mm: pad(date.getMinutes()),
    m: String(date.getMinutes()),
    ss: pad(date.getSeconds()),
    s: String(date.getSeconds()),
  };
  return format.replace(/YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g, (token) => tokens[token] ?? token);
}

function parseDateText(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  // 非法日期（如 2 月 30 日）会被 Date 顺延，构造后回读校验
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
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

function parsePickerText(text: string): Date | null {
  return parseDateText(text) ?? parseClockText(text);
}

const nativeGenerateConfig = {
  getWeekDay: (value: Date) => value.getDay(),
  getMillisecond: (value: Date) => value.getMilliseconds(),
  getSecond: (value: Date) => value.getSeconds(),
  getMinute: (value: Date) => value.getMinutes(),
  getHour: (value: Date) => value.getHours(),
  getDate: (value: Date) => value.getDate(),
  getMonth: (value: Date) => value.getMonth(),
  getYear: (value: Date) => value.getFullYear(),
  getNow: () => new Date(),
  getFixedDate: (fixed: string) => parseDateText(fixed) ?? new Date(fixed),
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
    getWeekFirstDate: (_locale: string, value: Date) => {
      const offset = (value.getDay() + 6) % 7;
      return update(value, (next) => {
        next.setDate(next.getDate() - offset);
      });
    },
    getWeek: (_locale: string, value: Date) => {
      const target = new Date(value.getFullYear(), value.getMonth(), value.getDate());
      target.setDate(target.getDate() - ((target.getDay() + 6) % 7) + 3);
      const firstThursday = new Date(target.getFullYear(), 0, 4);
      firstThursday.setDate(firstThursday.getDate() - ((firstThursday.getDay() + 6) % 7) + 3);
      return 1 + Math.round(
        (target.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000),
      );
    },
    format: (_locale: string, date: Date, format: string) => formatNativeDate(date, format),
    parse: (_locale: string, text: string, _formats: string[]) => parsePickerText(text),
    getShortWeekDays: () => ["一", "二", "三", "四", "五", "六", "日"],
    getShortMonths: () => [
      "1月", "2月", "3月", "4月", "5月", "6月",
      "7月", "8月", "9月", "10月", "11月", "12月",
    ],
  },
};

const NativeDatePicker = DatePicker.generatePicker(nativeGenerateConfig);
const NativeTimePicker = NativeDatePicker.TimePicker;

function toDateValue(value: string): Date | null {
  if (value.trim() === "") return null;
  return parseDateText(value);
}

function fromDateValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toClockDate(value: string): Date | null {
  if (value.trim() === "") return null;
  return parseClockText(value);
}

function fromClockDate(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface DatePickerFieldProps {
  label: string;
  /** YYYY-MM-DD；空串表示未选择 */
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
}

export function DatePickerField({
  label,
  value,
  onChange,
  disabled = false,
  allowClear = true,
  className,
}: DatePickerFieldProps) {
  const autoId = useId();
  return (
    <>
      <label className="uw-visually-hidden" htmlFor={autoId}>{label}</label>
      <NativeDatePicker
        id={autoId}
        aria-label={label}
        className={className}
        format="YYYY-MM-DD"
        value={toDateValue(value)}
        disabled={disabled}
        allowClear={allowClear}
        placeholder="选择日期"
        onChange={(next: Date | null) => onChange(next === null ? "" : fromDateValue(next))}
      />
    </>
  );
}

export interface TimePickerFieldProps {
  label: string;
  /** HH:mm；空串表示未选择 */
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  allowClear?: boolean;
  className?: string;
}

export function TimePickerField({
  label,
  value,
  onChange,
  disabled = false,
  allowClear = false,
  className,
}: TimePickerFieldProps) {
  const autoId = useId();
  return (
    <>
      <label className="uw-visually-hidden" htmlFor={autoId}>{label}</label>
      <NativeTimePicker
        id={autoId}
        aria-label={label}
        className={className}
        format="HH:mm"
        minuteStep={1}
        value={toClockDate(value)}
        disabled={disabled}
        allowClear={allowClear}
        needConfirm={false}
        placeholder="选择时间"
        onChange={(next: Date | null) => onChange(next === null ? "" : fromClockDate(next))}
      />
    </>
  );
}
