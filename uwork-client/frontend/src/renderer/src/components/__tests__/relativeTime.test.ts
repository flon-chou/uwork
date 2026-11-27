import { describe, expect, it } from "vitest";
import { relativeTime } from "../relativeTime";

const now = new Date(2026, 10, 25, 10, 30, 0);

describe("relativeTime", () => {
  it.each([
    ["2026-11-25T10:29:40", "刚刚"],
    ["2026-11-25T10:05:00", "25分钟前"],
    ["2026-11-25T08:00:00", "2小时前"],
    ["2026-11-24T23:10:00", "昨天"],
    ["2026-11-23T09:00:00", "2天前"],
    ["2026-11-10T09:00:00", "2026-11-10"],
    ["2025-12-30T09:00:00", "2025-12-30"],
    ["", "时间未知"],
    ["not-a-date", "时间未知"],
    ["2026-11-25T10:31:00", "刚刚"],
  ])("将 %s 显示为 %s", (value, expected) => {
    expect(relativeTime(value, now)).toBe(expected);
  });
});
