import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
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
  it("执行链统一折叠：思考/中间回复/工具入链，最终回复与 notice 平铺（四轮反馈）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "先看看文件", stream_state: "done" },
        { type: "thinking", id: "b2", text: "分析一下", stream_state: "done" },
        { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取文件 · /tmp/a.txt", state: "success", result_summary: "成功", result_text: "结果正文" },
        { type: "text", id: "b3", markdown: "**最终正文**", stream_state: "done" },
        { type: "notice", id: "n1", level: "warning", text: "提醒" },
      ]),
    }]} /></MemoryRouter>);
    // 终态：链块折叠仅组头可见；中间回复折叠在链内；最终回复与 notice 平铺
    expect(screen.getByText("执行工具 1 次，其中 0 次失败")).toBeInTheDocument();
    expect(screen.queryByText("先看看文件")).toBeNull();
    expect(screen.getByText("最终正文").tagName).toBe("STRONG");
    expect(screen.getByText("提醒")).toBeInTheDocument();
    expect(screen.queryByText("读取")).toBeNull();
    // 展开链块：中间回复以正文呈现，思考/工具为摘要行；行点击展开输出全文
    fireEvent.click(screen.getByRole("button", { name: /执行工具 1 次/ }));
    expect(screen.getByText("先看看文件")).toBeInTheDocument();
    expect(screen.getByText("思考")).toBeInTheDocument();
    expect(screen.getByText("读取")).toBeInTheDocument();
    fireEvent.click(screen.getByText("读取"));
    expect(screen.getByText("结果正文")).toBeInTheDocument();
  });

  it("纯思考轮成组显示「已思考」，无工具不渲染工具统计", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "想一下", stream_state: "done" },
        { type: "text", id: "b1", markdown: "正文", stream_state: "done" },
      ], "running"),
    }]} /></MemoryRouter>);
    expect(screen.getByText("已思考")).toBeInTheDocument();
    expect(screen.getByText("正文")).toBeInTheDocument();
  });

  it("活跃且无可见块时渲染三点脉冲；出现内容块后消失", () => {
    const { rerender } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "loading", message: assistant([], "draft"),
    }]} /></MemoryRouter>);
    expect(screen.getByRole("status", { name: "正在生成回复" })).toBeInTheDocument();
    rerender(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "updating", message: assistant([
        { type: "text", id: "b1", markdown: "正文", stream_state: "streaming" },
      ], "running"),
    }]} /></MemoryRouter>);
    expect(screen.queryByRole("status", { name: "正在生成回复" })).toBeNull();
  });

  it("用户消息操作行显示时间戳，且仅最新一条可重新编辑", () => {
    const user = (id: string, createdAt: string): ChatMessage => ({
      schema_version: 1, message_id: id, role: "user", lifecycle: "completed",
      blocks: [{ type: "text", id: `${id}-b`, markdown: id, stream_state: "done" }],
      created_at: createdAt, transport: "connected",
    });
    render(<MemoryRouter><ChatView messages={[
      { id: "u1", status: "success", message: user("u1", "2026-12-01T17:51:00") },
      { id: "u2", status: "success", message: user("u2", "2026-12-01T18:02:00") },
    ]} /></MemoryRouter>);
    expect(screen.getByText("2026-12-01 17:51")).toBeInTheDocument();
    expect(screen.getByText("2026-12-01 18:02")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "复制" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "重新编辑" })).toHaveLength(1); // 仅最新一条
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
    // 思考块入轮聚合组（不再单块容器）；最终回复仍按块容器包裹
    expect(document.querySelector(".uw-step-group")).not.toBeNull();
    expect(document.querySelector('[data-block-type="thinking"]')).toBeNull();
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
