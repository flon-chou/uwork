import { describe, expect, it } from "vitest";
import { describeError, errorMessage } from "../errors";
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

  it("向量模型未就绪文案与知识库无关，且不含技术名词", () => {
    const message = errorMessage(result("VECTOR_MODEL_REQUIRED"));
    expect(message).not.toContain("知识库");
    expect(message).not.toMatch(/模型|向量|嵌入|索引|分块|集合|块数/);
    expect(message).toContain("联系管理员");
  });
});
