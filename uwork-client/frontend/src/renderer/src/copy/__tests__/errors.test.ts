import { describe, expect, it } from "vitest";
import { chatSendMessage, describeError, errorMessage } from "../errors";
import type { AuthCallResult } from "../../api";

const result = (code: string, detail = "内部端点 /v1/chat/ 返回 SPEC-042"): AuthCallResult => ({
  status: 409, body: { code, detail },
});

describe("错误文案映射", () => {
  it("已知错误码使用产品文案，技术详情保留接口说明", () => {
    const error = describeError(result("SPACE_FOLDER_CONFIRM_REQUIRED"));
    expect(error.message).toContain("网络盘");
    expect(error.message).not.toContain("SPEC-042");
    expect(error.technicalDetail).toContain("/v1/chat/");
  });

  it("未知错误码回落通用文案", () => {
    expect(errorMessage(result("FUTURE_CODE"))).toBe("操作未完成，请稍后重试");
  });

  it("HOOKS_REQUEST_DENIED 透出拒绝原因，缺原因时回落可读兜底", () => {
    expect(chatSendMessage({ code: "HOOKS_REQUEST_DENIED", detail: "禁止提交密钥" }))
      .toBe("本次请求被拒绝：禁止提交密钥");
    expect(chatSendMessage({ code: "HOOKS_REQUEST_DENIED" }))
      .toBe("本次请求被拒绝，请调整后重试。");
  });

  it("个人偏好错误码映射为可读产品文案", () => {
    const expected: Array<[string, string]> = [
      ["PERSONAL_PREFERENCE_INVALID", "个人偏好内容不符合要求，请修改后再保存。"],
      ["PERSONAL_PREFERENCE_CORRUPT", "个人偏好数据异常，请稍后重试。"],
      ["PERSONAL_PREFERENCE_READ_FAILED", "个人偏好读取失败，请稍后重试。"],
      ["PERSONAL_PREFERENCE_WRITE_FAILED", "个人偏好保存失败，请稍后重试。"],
    ];
    for (const [code, message] of expected) {
      expect(errorMessage(result(code))).toBe(message);
    }
  });

  it("向量模型未就绪文案与知识库无关，且不含技术名词", () => {
    const message = errorMessage(result("VECTOR_MODEL_REQUIRED"));
    expect(message).not.toContain("知识库");
    expect(message).not.toMatch(/模型|向量|嵌入|索引|分块|集合|块数/);
    expect(message).toContain("联系管理员");
  });
});
