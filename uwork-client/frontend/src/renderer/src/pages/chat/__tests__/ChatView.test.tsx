import { readFileSync } from "node:fs";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { ChatView } from "../ChatView";
import type { ChatMessage } from "../UWorkChatProvider";

function assistant(blocks: ChatMessage["blocks"], lifecycle: ChatMessage["lifecycle"] = "completed"): ChatMessage {
  return {
    schema_version: 1, message_id: "a-1", reply_id: "a-1", role: "assistant",
    lifecycle, blocks, transport: "connected",
  };
}

describe("ChatView", () => {
  it("四类块均可渲染且 Markdown 生效", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "**正文**", stream_state: "done" },
        { type: "thinking", id: "b2", text: "思考", stream_state: "done" },
        { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "{}", state: "success", result_summary: "结果" },
        { type: "notice", id: "n1", level: "warning", text: "提醒" },
      ]),
    }]} /></MemoryRouter>);
    expect(screen.getByText("正文").tagName).toBe("STRONG");
    expect(screen.getByText("思考完成")).toBeInTheDocument();
    expect(screen.getByText("读取")).toBeInTheDocument();
    expect(screen.getByText("提醒")).toBeInTheDocument();
  });

  it("用户消息仅复制/重新编辑；助手消息无操作按钮；终态弱文字在气泡内", () => {
    render(<MemoryRouter><ChatView messages={[
      {
        id: "u-1", status: "success",
        message: {
          schema_version: 1, message_id: "u-1", role: "user", lifecycle: "completed",
          blocks: [{ type: "text", id: "ub", markdown: "用户问题", stream_state: "done" }],
          transport: "connected",
        },
      },
      {
        id: "a-1", status: "success",
        message: {
          ...assistant([], "interrupted"),
          terminal: { finished_reason: "interrupted" },
        },
      },
    ]} /></MemoryRouter>);
    expect(screen.getByText("用户问题")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新编辑" })).toBeInTheDocument();
    const assistantArea = screen.getByText("已打断，本轮按已产生用量结算。").closest(".uw-chat-assistant-blocks");
    expect(assistantArea).not.toBeNull();
    expect(assistantArea?.querySelectorAll("button")).toHaveLength(0);
  });
});

describe("块容器节奏（UI 修正轮 U-3）", () => {
  it("块按类型包裹容器（data-block-type）供统一宽度与节奏约束", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "思考", stream_state: "done" },
        { type: "text", id: "b1", markdown: "**正文**", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    expect(document.querySelector('[data-block-type="thinking"]')).not.toBeNull();
    expect(document.querySelector('[data-block-type="text"]')).not.toBeNull();
    expect(screen.getByText("正文").tagName).toBe("STRONG");
  });

  it("chat.css 块容器统一节奏：列 gap／宽度约束／代码块内滚，零色值字面量", () => {
    const text = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    expect(text).toMatch(/\.uw-chat-blocks\s*\{[^}]*flex-direction:\s*column/s);
    expect(text).toMatch(/\.uw-chat-blocks\s*\{[^}]*gap:\s*var\(--uw-space-2\)/s);
    expect(text).toMatch(/\.uw-chat-block\s*\{[^}]*max-width:\s*100%/s);
    expect(text).toMatch(/\.uw-chat \.uw-chat-md-code\s*\{[^}]*max-width:\s*100%/s);
    expect(text).not.toMatch(/#[0-9a-fA-F]{3,8}[;\s}]/); // 零色值字面量（§18）
  });
});
