import { readFileSync } from "node:fs";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ChatView } from "../ChatView";
import type { ChatMessage } from "../UWorkChatProvider";

function assistant(blocks: ChatMessage["blocks"], lifecycle: ChatMessage["lifecycle"] = "completed"): ChatMessage {
  return {
    schema_version: 1, message_id: "a-1", reply_id: "a-1", role: "assistant",
    lifecycle, blocks, transport: "connected",
  };
}

describe("ChatView", () => {
  it("分段折叠：终态只留回合头＋尾部回复；展开后叙事夹间、思考行/工具组各自折叠（六轮反馈）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "先看看文件", stream_state: "done" },
        { type: "thinking", id: "b2", text: "分析一下", stream_state: "done" },
        { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取文件 · /tmp/a.txt", state: "success", result_summary: "成功", result_text: "结果正文" },
        { type: "text", id: "b3", markdown: "**最终正文**", stream_state: "done" },
        { type: "notice", id: "n1", level: "warning", text: "提醒" },
      ]),
    }]} /></MemoryRouter>);
    // 终态：过程区折叠，中间叙事/思考行/工具组隐藏；最终回复与 notice 常显
    expect(screen.queryByText("已处理 · 已执行 1")).toBeNull();
    expect(screen.queryByText("先看看文件")).toBeNull();
    expect(screen.getByText("最终正文").tagName).toBe("STRONG");
    expect(screen.getByText("提醒")).toBeInTheDocument();
    // 展开过程区：中间叙事夹间常显，思考行与工具组各自呈折叠头
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByText("先看看文件")).toBeInTheDocument();
    expect(screen.getByText("深度思考")).toBeInTheDocument();
    expect(screen.getByText("已处理 · 已执行 1")).toBeInTheDocument();
    expect(screen.queryByText("读取")).toBeNull();
    // 展开工具组见摘要行；行点击展开输出全文
    fireEvent.click(screen.getByRole("button", { name: /已处理 · 已执行 1/ }));
    expect(screen.getByText("读取")).toBeInTheDocument();
    fireEvent.click(screen.getByText("读取"));
    expect(screen.getByText("结果正文")).toBeInTheDocument();
  });

  it("纯思考轮呈「深度思考」行，无工具不渲染工具统计", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "想一下", stream_state: "done" },
        { type: "text", id: "b1", markdown: "正文", stream_state: "done" },
      ], "running"),
    }]} /></MemoryRouter>);
    expect(screen.getByText("深度思考")).toBeInTheDocument();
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
    // 思考行入过程区（终态折叠隐藏）；最终回复仍按块容器包裹
    expect(document.querySelector(".uw-thinking-row")).toBeNull();
    expect(document.querySelector('[data-block-type="thinking"]')).toBeNull();
    expect(document.querySelector('[data-block-type="text"]')).not.toBeNull();
    expect(screen.getByText("正文").tagName).toBe("STRONG");
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(document.querySelector(".uw-thinking-row")).not.toBeNull();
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

// ---------------------------------------------------------------------------
// 五轮反馈：用户气泡附件卡行/正文限高弹窗/AI flat 附件可达/执行链限高
// ---------------------------------------------------------------------------


/** FileCard 文件名按扩展名拆 span、点击面在内层 file 节点；按整名定位（点击＝预览）。 */
function fileCardOf(container: HTMLElement, name: string): HTMLElement {
  const node = [...container.querySelectorAll<HTMLElement>(".ant-file-card-file")]
    .find((el) => el.textContent?.includes(name));
  expect(node).toBeDefined();
  return node!;
}

const attachmentActionsStub = () => ({
  onConfirmAdd: vi.fn(), onPreview: vi.fn(), onSystemOpen: vi.fn(),
  onRemove: vi.fn(), onReselect: vi.fn(),
});

function userMessage(blocks: ChatMessage["blocks"]): ChatMessage {
  return {
    schema_version: 1, message_id: "u-1", role: "user", lifecycle: "completed",
    blocks, transport: "connected", client_message_id: "11111111-1111-4111-8111-111111111111",
    created_at: "2026-12-01T10:00:00Z",
  };
}

describe("用户气泡附件与正文限高（五轮反馈）", () => {
  it("附件卡挂 Bubble header 槽（气泡背景之外）；卡点击触发 preview 桥", () => {
    const actions = attachmentActionsStub();
    render(<MemoryRouter><ChatView attachmentActions={actions} messages={[{
      id: "u-1", status: "success", message: userMessage([
        { type: "attachment", id: "att-1", attachment_id: "att-1", name: "纪要.docx", size: 2048, mime: "docx", status: "attached" },
        { type: "text", id: "b1", markdown: "请看这份纪要", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    const card = fileCardOf(document.body, "纪要.docx");
    // 七轮反馈 F6：附件卡在气泡外（header 槽），不在气泡内容面内
    expect(card.closest(".ant-bubble-header")).not.toBeNull();
    expect(document.querySelector(".ant-bubble-content")?.contains(card)).toBe(false);
    fireEvent.click(card);
    expect(actions.onPreview).toHaveBeenCalledWith("att-1");
  });

  it("用户正文纯文本渲染（不走 markdown，换行保留）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "u-1", status: "success", message: userMessage([
        { type: "text", id: "b1", markdown: "第一行\n第二行 **粗体**", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    const node = document.querySelector(".uw-chat-user-text");
    expect(node?.textContent).toBe("第一行\n第二行 **粗体**");
    // 气泡内无 markdown 渲染面（气泡高度贴内容，不再被段落/空行撑高）
    expect(document.querySelector(".uw-chat-user-bubble .x-markdown")).toBeNull();
    expect(document.querySelector(".uw-chat-user-bubble strong")).toBeNull();
  });

  it("无附件的用户消息不占 header 槽（不留空 header 白）", () => {
    render(<MemoryRouter><ChatView attachmentActions={attachmentActionsStub()} messages={[{
      id: "u-1", status: "success", message: userMessage([
        { type: "text", id: "b1", markdown: "无附件消息", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    expect(document.querySelector(".ant-bubble-header")).toBeNull();
  });

  it("AI flat 附件块经 attachmentActions 可达（不再落空 UnsupportedBlockView）", () => {
    const actions = attachmentActionsStub();
    const { container } = render(<MemoryRouter><ChatView attachmentActions={actions} messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "attachment", id: "att-9", attachment_id: "att-9", name: "台账.xlsx", size: 8, mime: "xlsx", status: "ready" },
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(fileCardOf(container, "台账.xlsx"));
    expect(actions.onPreview).toHaveBeenCalledWith("att-9");
  });

  it("超长用户正文限高截断＋查看详情弹窗含全文＋footer 关闭", async () => {
    const longText = "长".repeat(400);
    const { userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<MemoryRouter><ChatView messages={[{
      id: "u-1", status: "success", message: userMessage([
        { type: "text", id: "b1", markdown: longText, stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    // 截断容器与弱化入口
    expect(document.querySelector(".uw-chat-user-content[data-clamped]")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "查看详情" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toBeInTheDocument();
    expect(dialog.textContent).toContain(longText); // 弹窗含全文
    // antd 双汉字按钮自动插空格（「关 闭」）；jsdom 无动画事件：等退场 motion 类
    // 应用后手动补 transitionend；antd Modal 关闭后默认保留 DOM（隐藏），
    // 断言退场类清除＝已关
    fireEvent.click(screen.getByRole("button", { name: /关\s*闭/ }));
    await waitFor(() => expect(document.querySelector(".ant-modal")?.className).toContain("ant-zoom-leave"));
    await new Promise((resolve) => setTimeout(resolve, 150));
    fireEvent.transitionEnd(document.querySelector(".ant-modal")!);
    await waitFor(() => {
      const modal = document.querySelector(".ant-modal");
      expect(modal?.className).not.toContain("ant-zoom-leave");
      expect(modal?.className).not.toContain("ant-zoom-enter");
    });
  });

  it("短正文不截断、不出查看详情入口", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "u-1", status: "success", message: userMessage([
        { type: "text", id: "b1", markdown: "短正文", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    expect(document.querySelector(".uw-chat-user-content[data-clamped]")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看详情" })).toBeNull();
  });
});

describe("执行链行区限高（五轮反馈；chat.css 契约）", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it(".uw-step-rows 320px 限高纵向滚动；用户正文 160px 限高", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*max-height:\s*320px/s);
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toMatch(/\.uw-chat-user-content\[data-clamped\][^{]*\{[^}]*max-height:\s*160px/s);
  });
});

// ---------------------------------------------------------------------------
// 七轮反馈：用户气泡贴内容/纯文本正文（chat.css 契约）
// ---------------------------------------------------------------------------

describe("用户气泡样式契约（七轮反馈）", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it("用户实底气泡归零 min-height（高度贴内容）；正文纯文本 pre-wrap", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-chat \.ant-bubble-end \.ant-bubble-content-filled\s*\{[^}]*min-height:\s*0/s);
    expect(css).toMatch(/\.uw-chat-user-text\s*\{[^}]*white-space:\s*pre-wrap/s);
    // 用户正文不再经 markdown 渲染面（旧 x-markdown 覆盖已退役）
    expect(css).not.toMatch(/\.uw-chat-user-bubble \.x-markdown/);
  });
});

describe("空态布局样式契约（七轮反馈）", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it("空态同簇：hero/输入卡/预置网格共列，顶缘拖拽条在位", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-chat-empty-stack\s*\{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.uw-chat-empty-stack\s*\{[^}]*gap:\s*var\(--uw-space-4\)/s);
    expect(css).toMatch(/\.uw-chat-empty-hero\s*\{/);
    expect(css).toMatch(/\.uw-chat-empty-drag\s*\{[^}]*height:\s*28px/s);
  });
});
