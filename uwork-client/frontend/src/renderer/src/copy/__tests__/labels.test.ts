import { describe, expect, it } from "vitest";
import { capabilityOriginLabel, expertStatusLabel, kbStatusLabel, ledgerSourceLabel, ledgerTypeLabel, orgRoleLabel, orgStatusLabel, subscriptionStatusLabel } from "../labels";

describe("文案映射", () => {
  it("覆盖已知枚举并统一回落", () => {
    expect(ledgerSourceLabel("purchase")).toBe("套餐购买");
    expect(ledgerTypeLabel("platform_covered")).toBe("平台尾差");
    expect(subscriptionStatusLabel("past_due")).toBe("续费逾期");
    expect(orgRoleLabel("owner")).toBe("所有者");
    expect(orgStatusLabel("archived")).toBe("已归档");
    expect(capabilityOriginLabel("custom")).toBe("自定义");
    expect(kbStatusLabel("indexing")).toBe("索引中");
    expect(expertStatusLabel("authorized")).toBe("已授权");
    expect(ledgerTypeLabel("future_type")).toBe("其他");
  });
});
