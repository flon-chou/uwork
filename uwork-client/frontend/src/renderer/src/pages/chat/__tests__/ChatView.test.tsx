import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { ChatView } from "../ChatView";

describe("ChatView", () => {
  it("四类块均可渲染且 Markdown 生效", () => {
    render(<MemoryRouter><ChatView running={false} items={[{ key: "a1", role: "assistant", blocks: [
      { type: "text", markdown: "**正文**" },
      { type: "thinking", text: "思考", done: true },
      { type: "tool", call: { id: "t1", name: "读取", input: "{}" }, result: "结果", state: "success" },
      { type: "notice", level: "warning", text: "提醒" },
    ] }]} /></MemoryRouter>);
    expect(screen.getByText("正文").tagName).toBe("STRONG");
    expect(screen.getByText("思考完成")).toBeInTheDocument();
    expect(screen.getByText("读取")).toBeInTheDocument();
    expect(screen.getByText("提醒")).toBeInTheDocument();
  });
});
