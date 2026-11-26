import { describe, expect, it } from "vitest";
import { fromHistory } from "../fromHistory";

describe("历史消息适配", () => {
  it("拆出文本、思考、工具调用与工具结果，不输出 JSON 原文", () => {
    const items = fromHistory([{ role: "assistant", content: [
      { type: "thinking", thinking: "先分析", finished_at: "2026-11-24T00:00:00Z" },
      { type: "tool_call", id: "t1", name: "Read", input: "{\"file_path\":\"/tmp/a\"}", state: "success" },
      { type: "tool_result", id: "t1", name: "Read", output: [{ type: "text", text: "内容" }], state: "success" },
      { type: "text", text: "**完成**" },
    ] }]);
    expect(items[0].blocks.map((block) => block.type)).toEqual(["thinking", "tool", "text"]);
    expect(items[0].blocks[1]).toEqual({
      type: "tool",
      call: { id: "t1", name: "Read", input: "{\"file_path\":\"/tmp/a\"}" },
      result: "内容",
      state: "success",
    });
    expect(JSON.stringify(items[0].blocks)).not.toContain('"type":"tool_call"');
  });

  it("未知块降为暂不支持提示", () => {
    const items = fromHistory([{ role: "assistant", content: [{ type: "future", value: { secret: true } }] }]);
    expect(items[0].blocks[0]).toEqual({ type: "notice", level: "warning", text: "暂不支持的内容" });
  });
});
