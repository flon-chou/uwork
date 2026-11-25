import { describe, expect, it } from "vitest";
import { codeOf, detailOf, type AuthCallResult } from "../api";

const result = (detail: AuthCallResult["body"]["detail"]): AuthCallResult => ({
  status: 422,
  body: { detail },
});

describe("工作空间错误投影", () => {
  it("从对象 detail 读取错误码与真实消息", () => {
    const outcome = result({ code: "SPACE_FOLDER_CONFIRM_REQUIRED", message: "请确认网络盘" });
    expect(codeOf(outcome)).toBe("SPACE_FOLDER_CONFIRM_REQUIRED");
    expect(detailOf(outcome)).toBe("请确认网络盘");
  });

  it("兼容字符串 detail 与顶层 code", () => {
    expect(codeOf({ status: 409, body: { code: "SPACE_NAME_TAKEN" } }))
      .toBe("SPACE_NAME_TAKEN");
    expect(detailOf(result("空间重名"))).toBe("空间重名");
  });

  it("缺失错误细节时使用通用兜底", () => {
    expect(codeOf(result(undefined))).toBeUndefined();
    expect(detailOf(result(undefined))).toBe("请求失败，请稍后重试");
  });
});
