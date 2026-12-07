import { describe, expect, it } from "vitest";
import { formatDateTime, parseTimestamp, relativeTime } from "../../format/datetime";

const now = new Date(2026, 10, 25, 10, 30, 0);

describe("relativeTime", () => {
  it.each([
    ["2026-11-25T10:29:40+08:00", "刚刚"],
    ["2026-11-25T10:05:00+08:00", "25分钟前"],
    ["2026-11-25T08:00:00+08:00", "2小时前"],
    ["2026-11-24T23:10:00+08:00", "昨天"],
    ["2026-11-23T09:00:00+08:00", "2天前"],
    ["2026-11-10T09:00:00+08:00", "2026-11-10"],
    ["2025-12-30T09:00:00+08:00", "2025-12-30"],
    ["", "时间未知"],
    ["not-a-date", "时间未知"],
    ["2026-11-25T10:31:00+08:00", "刚刚"],
  ])("将 %s 显示为 %s", (value, expected) => {
    expect(relativeTime(value, now)).toBe(expected);
  });
});

describe("parseTimestamp", () => {
  it("把无时区字符串按 UTC 解释", () => {
    expect(parseTimestamp("2026-12-07T10:00:00")?.toISOString())
      .toBe("2026-12-07T10:00:00.000Z");
    expect(parseTimestamp("2026-12-07 10:00:00")?.toISOString())
      .toBe("2026-12-07T10:00:00.000Z");
  });

  it("保持显式偏移", () => {
    expect(parseTimestamp("2026-12-07T10:00:00+08:00")?.toISOString())
      .toBe("2026-12-07T02:00:00.000Z");
  });

  it("非法值返回 null", () => {
    expect(parseTimestamp("not-a-date")).toBeNull();
  });

  it("相对与绝对时间对同一 naive-UTC 时刻同源", () => {
    const value = "2026-12-07T10:00:00";
    const sixMinutesLater = new Date("2026-12-07T10:06:00Z");
    expect(relativeTime(value, sixMinutesLater)).toBe("6分钟前");
    expect(formatDateTime(value, sixMinutesLater)).toBe(formatDateTime(value));
  });
});