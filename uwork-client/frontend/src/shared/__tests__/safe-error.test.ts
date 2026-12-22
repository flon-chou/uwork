import { describe, expect, it } from "vitest";

import { errorNameOf } from "../safe-error";

describe("safe-error", () => {
  it("只暴露错误类名", () => {
    expect(errorNameOf(new TypeError("用户正文 marker-secret"))).toBe("TypeError");
    expect(errorNameOf("marker-secret")).toBe("UnknownError");
    expect(errorNameOf({ message: "marker-secret" })).toBe("UnknownError");
  });
});
