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
    expect(detailOf(outcome)).toBe("该文件夹位于网络盘或可移动盘，请确认后继续。");
  });

  it("兼容字符串 detail 与顶层 code", () => {
    expect(codeOf({ status: 409, body: { code: "SPACE_NAME_TAKEN" } }))
      .toBe("SPACE_NAME_TAKEN");
    expect(detailOf({ status: 409, body: { code: "SPACE_NAME_TAKEN", detail: "空间重名" } })).toBe("工作空间名称已存在，请换一个名称。");
  });

  it("缺失错误细节时使用通用兜底", () => {
    expect(codeOf(result(undefined))).toBeUndefined();
    expect(detailOf(result(undefined))).toBe("操作未完成，请稍后重试");
  });
});
