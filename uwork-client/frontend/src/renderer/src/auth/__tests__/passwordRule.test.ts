import { describe, expect, it } from "vitest";
import { PASSWORD_RULE_TEXT, passwordProblems } from "../passwordRule";

describe("密码规则单源", () => {
  it("三种表单消费同一规则", () => {
    expect(passwordProblems("1234567890")).toEqual(["不能是纯数字"]);
    expect(passwordProblems("abcdefghij")).toEqual(["不能是纯字母"]);
    expect(passwordProblems("short1")).toEqual(["至少 10 个字符"]);
    expect(passwordProblems("valid-pass-2026")).toEqual([]);
    expect(PASSWORD_RULE_TEXT).toContain("至少 10 个字符");
  });
});
