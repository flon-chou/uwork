import { describe, expect, it } from "vitest";
import { newTraceId, withTraceHeader } from "../trace";
import { isTraceId } from "../../shared/safe-ids";

describe("主进程 trace", () => {
  it("newTraceId 形态为 tr + 10 位 [a-z2-7] 且每次不同", () => {
    const ids = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const id = newTraceId();
      expect(isTraceId(id)).toBe(true);
      ids.add(id);
    }
    expect(ids.size).toBe(200);
  });

  it("withTraceHeader 写入 X-UWork-Trace-Id 并保留原 headers 与 init", () => {
    const init = withTraceHeader({
      method: "POST",
      headers: { authorization: "Bearer x", "content-type": "application/json" },
      body: "{}",
    });
    const headers = new Headers(init.headers);
    expect(isTraceId(headers.get("x-uwork-trace-id"))).toBe(true);
    expect(headers.get("authorization")).toBe("Bearer x");
    expect(headers.get("content-type")).toBe("application/json");
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
  });

  it("每次调用生成新的 trace_id 并覆盖已有头", () => {
    const first = new Headers(
      withTraceHeader({ headers: { "X-UWork-Trace-Id": "traaaaaaaaaa" } }).headers,
    ).get("x-uwork-trace-id");
    const second = new Headers(withTraceHeader().headers).get("x-uwork-trace-id");
    expect(isTraceId(first)).toBe(true);
    expect(isTraceId(second)).toBe(true);
    expect(first).not.toBe("traaaaaaaaaa");
    expect(first).not.toBe(second);
  });

  it("不修改调用方传入的 headers 对象", () => {
    const original = new Headers({ authorization: "Bearer x" });
    withTraceHeader({ headers: original });
    expect(original.has("x-uwork-trace-id")).toBe(false);
    expect(original.get("authorization")).toBe("Bearer x");
  });
});
