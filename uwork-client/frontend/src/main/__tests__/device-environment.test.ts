import { describe, expect, it } from "vitest";

import { deviceTimezone } from "../device-environment";

describe("设备时区探测", () => {
  it("返回非空 IANA 时区名", () => {
    const timezone = deviceTimezone();

    expect(typeof timezone).toBe("string");
    expect(timezone).not.toBe("");
    expect(timezone).toContain("/");
  });

  it("探测失败时返回 null 而不是编造时区", () => {
    const original = Intl.DateTimeFormat;
    // 模拟运行时不支持 resolvedOptions().timeZone 的环境
    // @ts-expect-error 测试替身：只需保留被调用面
    Intl.DateTimeFormat = class {
      resolvedOptions(): { timeZone?: string } {
        return {};
      }
    };
    try {
      expect(deviceTimezone()).toBeNull();
    } finally {
      Intl.DateTimeFormat = original;
    }
  });
});
