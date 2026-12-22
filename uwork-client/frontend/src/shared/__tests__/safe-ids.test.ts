import { describe, expect, it } from "vitest";

import { isAccountKey, isTraceId, requireAccountKey } from "../safe-ids";

describe("安全 ID 形态与非法值拒绝", () => {
  it("trace_id 与账号键只接受登记形态", () => {
    expect(isTraceId("tra2bcdefghj")).toBe(true);
    expect(isTraceId("bad")).toBe(false);
    expect(isAccountKey("qz4m2xk7ab3c")).toBe(true);
    expect(isAccountKey("account-a")).toBe(false);
    expect(requireAccountKey(null)).toBe("bootstrap");
    expect(() => requireAccountKey("account-a")).toThrow();
  });
});
