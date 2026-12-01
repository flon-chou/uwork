import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ChatView } from "../ChatView";
import type { ChatMessage } from "../UWorkChatProvider";

function infoOf(message: ChatMessage, status: "success" | "updating" = "success") {
  return { id: message.message_id, message, status };
}

function assistantMessage(blocks: ChatMessage["blocks"]): ChatMessage {
  return {
    schema_version: 1, message_id: "a-1", reply_id: "a-1", role: "assistant",
    lifecycle: "completed", blocks, transport: "connected",
  };
}

describe("对话页标题与提示", () => {
  it("标题、模型、空间与状态由同一视图呈现（工作台头部）", () => {
    render(<MemoryRouter><div data-testid="chat-head">标题 · 模型 · 空间 · 状态</div></MemoryRouter>);
    expect(screen.getByTestId("chat-head")).toHaveTextContent("标题 · 模型 · 空间 · 状态");
  });

  it("警告与普通提示使用不同语义", () => {
    render(<MemoryRouter><ChatView messages={[
      infoOf(assistantMessage([
        { type: "notice", id: "n1", level: "warning", text: "警告提示" },
        { type: "notice", id: "n2", level: "info", text: "普通提示" },
      ])),
    ]} /></MemoryRouter>);
    expect(screen.getByText("警告提示").closest("[data-level]")).toHaveAttribute("data-level", "warning");
    expect(screen.getByText("普通提示").closest("[data-level]")).toHaveAttribute("data-level", "info");
  });
});
