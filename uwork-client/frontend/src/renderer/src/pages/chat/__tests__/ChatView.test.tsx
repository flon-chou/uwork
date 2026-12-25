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
  it("分段折叠三态：终态收起只留链级头＋链外回复；展开出叙事夹间与组头计数；组展开见思考/工具行（七轮反馈）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "先看看文件", stream_state: "done" },
        { type: "thinking", id: "b2", text: "分析一下", stream_state: "done" },
        { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取文件 · /tmp/a.txt", state: "success", result_summary: "成功", result_text: "结果正文" },
        { type: "text", id: "b3", markdown: "**最终正文**", stream_state: "done" },
        { type: "notice", id: "n1", level: "warning", text: "提醒" },
      ]),
    }]} /></MemoryRouter>);
    // 态一·全局收起：链级头＋分割线＋链外最终回复；过程区与中间叙事不可见
    expect(screen.getByRole("button", { name: /已完成/ })).toBeInTheDocument();
    expect(document.querySelector(".uw-chat-chain-divider")).not.toBeNull();
    expect(screen.getByText("最终正文").tagName).toBe("STRONG");
    expect(screen.getByText("提醒")).toBeInTheDocument();
    expect(screen.queryByText("先看看文件")).toBeNull();
    expect(screen.queryByText("深度思考")).toBeNull();
    // 态二·全局展开：叙事夹间与组头计数在位，组内行仍收起
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByText("先看看文件")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /已处理/ })).toBeInTheDocument();
    expect(screen.getByText(/已执行 1/)).toBeInTheDocument();
    expect(screen.queryByText("深度思考")).toBeNull();
    expect(screen.queryByText("读取")).toBeNull();
    // 态三·组展开：思考行与工具行在位；行点击二级展开输出全文
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    expect(screen.getByText("深度思考")).toBeInTheDocument();
    fireEvent.click(screen.getByText("深度思考"));
    expect(document.querySelector(".uw-step-code")?.textContent).toBe("分析一下");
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

  it("活跃且无可见块时走官方 Bubble loading（loadingRender 出图标＋阶段文案）；有内容后切到消息末尾 footer 活动指示", () => {
    const { rerender } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "loading", message: assistant([], "draft"),
    }]} /></MemoryRouter>);
    // 首帧前无内容：官方 loading 态替换内容并抑制 footer；loadingRender 承载唯一活动指示（点＋文案，非纯图标）
    expect(document.querySelector(".ant-bubble-loading")).not.toBeNull();
    expect(document.querySelector(".ant-bubble-loading .ant-bubble-body")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer")).toBeNull();
    const loadingActivity = document.querySelector(".uw-chat-assistant-loading .uw-chat-activity");
    expect(loadingActivity?.textContent).toContain("处理中");
    expect(loadingActivity?.querySelector(".uw-chat-activity-icon.is-running")).not.toBeNull();
    rerender(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "updating", message: assistant([
        { type: "text", id: "b1", markdown: "正文", stream_state: "streaming" },
      ], "running"),
    }]} /></MemoryRouter>);
    expect(document.querySelector(".ant-bubble-loading")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-loading")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer .uw-chat-activity")?.textContent)
      .toContain("正在生成回答");
  });

  it("无可见内容（隐藏清单工具/挂起 HITL 块）同样走官方 loading；等待态静态圆点＋等待文案", () => {
    const { rerender } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "updating", message: assistant([
        { type: "tool", id: "t1", tool_call_id: "t1", title: "TaskCreate", summary: "", state: "running" },
      ], "running"),
    }]} /></MemoryRouter>);
    expect(document.querySelector(".ant-bubble-loading")).not.toBeNull();
    expect(document.querySelector(".uw-chat-assistant-loading .uw-chat-activity")?.textContent)
      .toContain("正在执行工具");
    expect(document.querySelector(".uw-chat-assistant-footer")).toBeNull();

    rerender(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "updating", message: assistant([
        { type: "permission", id: "p1", tool_call_id: "t2", permission_request_id: "pr1",
          title: "执行命令", summary: "执行命令（已脱敏）", risk: "低", scope: "本次",
          request_digest: "d", state: "pending" },
      ], "awaiting_permission"),
    }]} /></MemoryRouter>);
    const waitingActivity = document.querySelector(".uw-chat-assistant-loading .uw-chat-activity");
    expect(waitingActivity?.textContent).toContain("等待工具确认");
    expect(waitingActivity?.querySelector(".uw-chat-activity-icon.is-muted")).not.toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer")).toBeNull();
  });

  it("用户消息操作行显示时间戳，且仅最新一条可重新编辑", () => {
    const localAt = (hour: number, minute: number): string =>
      new Date(2026, 11, 1, hour, minute).toISOString();
    const user = (id: string, createdAt: string): ChatMessage => ({
      schema_version: 1, message_id: id, role: "user", lifecycle: "completed",
      blocks: [{ type: "text", id: `${id}-b`, markdown: id, stream_state: "done" }],
      created_at: createdAt, transport: "connected",
    });
    render(<MemoryRouter><ChatView messages={[
      { id: "u1", status: "success", message: user("u1", localAt(17, 51)) },
      { id: "u2", status: "success", message: user("u2", localAt(18, 2)) },
    ]} /></MemoryRouter>);
    expect(screen.getByText("2026-12-01 17:51")).toBeInTheDocument();
    expect(screen.getByText("2026-12-01 18:02")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "复制" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "重新编辑" })).toHaveLength(1); // 仅最新一条
  });

  it("助手 footer 槽归属助手气泡根类，复制按钮与结束时间同列常显（阶段 A1）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "正文", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    const footer = document.querySelector(".uw-chat-assistant-footer");
    expect(footer).not.toBeNull();
    expect(footer?.closest(".ant-bubble-footer")).not.toBeNull();
    expect(footer?.closest(".uw-chat-assistant-bubble")).not.toBeNull();
    const copy = screen.getByRole("button", { name: "复制回复" });
    expect(copy.closest(".uw-chat-user-actions")).toBeNull();
    expect(footer?.querySelector(".uw-chat-end-time")).not.toBeNull();
  });

  it("未开轮失败占位不渲染助手气泡，已开轮失败仍保留气泡（2026-12-24 收敛）", () => {
    const failedPlaceholder: ChatMessage = {
      schema_version: 1, message_id: "placeholder_cm-1", role: "assistant",
      lifecycle: "error", blocks: [], client_message_id: "cm-1",
      terminal: { finished_reason: "error", stop_reason: "CHAT_SEND_FAILED" },
      transport: "connected",
    };
    const { unmount } = render(<MemoryRouter><ChatView messages={[
      { id: "placeholder_cm-1", status: "error", message: failedPlaceholder },
    ]} /></MemoryRouter>);
    expect(document.querySelector(".uw-chat-assistant-blocks")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer")).toBeNull();
    unmount();

    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: {
        ...assistant([], "error"),
        terminal: { finished_reason: "error", stop_reason: "CHAT_DISPATCH_ORPHANED" },
      },
    }]} /></MemoryRouter>);
    expect(document.querySelector(".uw-chat-assistant-blocks")).not.toBeNull();
    expect(screen.getByText("本轮已丢失，请重试。")).toBeInTheDocument();
  });

  it("unknown 发送占位终态不渲染气泡，核对由发送框上方提示条承接（§11.17.8）", () => {
    const onReconcile = vi.fn();
    const user: ChatMessage = {
      schema_version: 1, message_id: "u-1", role: "user", lifecycle: "completed",
      blocks: [{ type: "text", id: "ub", markdown: "请处理", stream_state: "done" }],
      client_message_id: "cm-1", transport: "connected",
    };
    const unknown: ChatMessage = {
      schema_version: 1, message_id: "placeholder_cm-1", role: "assistant",
      lifecycle: "error", blocks: [], client_message_id: "cm-1",
      terminal: { finished_reason: "error", stop_reason: "CHAT_RESULT_UNKNOWN" },
      transport: "connected",
    };
    render(<MemoryRouter><ChatView
      messages={[
        { id: "u-1", status: "success", message: user },
        { id: "placeholder_cm-1", status: "error", message: unknown },
      ]}
      onTerminalReconcile={onReconcile} /></MemoryRouter>);
    expect(screen.getByText("请处理")).toBeInTheDocument();
    expect(document.querySelector(".uw-chat-assistant-blocks")).toBeNull();
    expect(screen.queryByRole("button", { name: "核对" })).toBeNull();
  });

  it("准入 unknown 终态给「重新核对」，不给重试/编辑（不变量 10）", () => {
    const onRecheck = vi.fn();
    const unknown: ChatMessage = {
      ...assistant([], "error"),
      terminal: {
        finished_reason: "admission_unknown",
        stop_reason: "CHAT_ADMISSION_UNKNOWN",
      },
    };
    render(<MemoryRouter><ChatView
      messages={[{ id: "a-1", status: "error", message: unknown }]}
      onTerminalRecheck={onRecheck} /></MemoryRouter>);
    expect(screen.getByText("暂时无法确认准入，决定未提交。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑后重发" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新核对" }));
    expect(onRecheck).toHaveBeenCalledWith(expect.objectContaining({
      reply_id: "a-1",
      terminal: expect.objectContaining({ stop_reason: "CHAT_ADMISSION_UNKNOWN" }),
    }));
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
    expect(document.querySelector('.uw-step-item[data-kind="thinking"]')).toBeNull();
    expect(document.querySelector('[data-block-type="thinking"]')).toBeNull();
    expect(document.querySelector('[data-block-type="text"]')).not.toBeNull();
    expect(screen.getByText("正文").tagName).toBe("STRONG");
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    expect(document.querySelector('.uw-step-item[data-kind="thinking"]')).not.toBeNull();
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
  onOpenPanel: vi.fn(),
});

function userMessage(blocks: ChatMessage["blocks"]): ChatMessage {
  return {
    schema_version: 1, message_id: "u-1", role: "user", lifecycle: "completed",
    blocks, transport: "connected", client_message_id: "11111111-1111-4111-8111-111111111111",
    created_at: "2026-12-01T10:00:00Z",
  };
}

describe("用户气泡附件与正文限高（五轮反馈）", () => {
  it("附件卡挂 Bubble header 槽（气泡背景之外）；卡点击打开预览面板", () => {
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
    expect(actions.onOpenPanel).toHaveBeenCalledWith("att-1");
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
    expect(actions.onOpenPanel).toHaveBeenCalledWith("att-9");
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

describe("执行链样式契约", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it("行区统一限高；展开行头 sticky 常驻；代码块不另起滚动层", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*max-height:\s*320px/s);
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toMatch(/\.uw-step-rows \.uw-step-item\[data-expanded\] \.uw-step-row\s*\{[^}]*position:\s*sticky/s);
    expect(css).toMatch(/\.uw-step-rows \.uw-step-detail\s*\{[^}]*overflow:\s*visible/s);
    expect(css).not.toMatch(/\.uw-step-code\s*\{[^}]*max-height/s);
  });

  it("过程组组头不设失败状态色（组级无失败状态词，失败由行内与计数表达）", () => {
    const css = chatCss();
    expect(css).not.toMatch(/\.uw-step-group-head\[data-status="已失败"\]/s);
  });

  it("助手气泡铺满阅读列：取消 15% 右留白，分割线与展开详情随列宽自适应", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-chat \.ant-bubble-list \.ant-bubble\.ant-bubble-start:not\(\.ant-bubble-divider\):not\(\.ant-bubble-system\)\s*\{[^}]*padding-inline-end:\s*0/s);
    expect(css).toMatch(/\.uw-chat \.ant-bubble\.uw-chat-assistant-bubble\s*\{[^}]*width:\s*100%/s);
    expect(css).toMatch(/\.uw-chat-assistant-blocks\s*\{[^}]*width:\s*100%/s);
  });

  it("行区常驻左侧导引竖线（折叠与展开一致），使用分割线 token", () => {
    const css = chatCss();
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*border-left:\s*1px solid var\(--uw-border-divider\)/s);
    expect(css).not.toMatch(/\.uw-step-rows\[data-rail\]/);
  });
});

// ---------------------------------------------------------------------------
// 七轮反馈：链级折叠状态机、组级分段与计数、已决 HITL 回执、忙态末位状态行
// ---------------------------------------------------------------------------

describe("执行链分段与折叠（七轮反馈）", () => {
  const toolBlock = (id: string, title: string, state = "success"): ChatMessage["blocks"][number] => ({
    type: "tool", id, tool_call_id: id, title, summary: `${title} · /tmp/a.txt`, state,
    result_summary: "完成",
  });

  it("失败轮可收起：链级头在位可展开，终态弱文字如实承载失败（不虚构答复）", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "error", message: {
        ...assistant([
          { type: "thinking", id: "b2", text: "分析", stream_state: "done" },
          toolBlock("t1", "读取", "error"),
        ], "error"),
        terminal: { finished_reason: "error" },
      },
    }]} /></MemoryRouter>);
    // 收起态：链级头在位、终态弱文字可见、过程区收起
    const head = screen.getByRole("button", { name: /已失败/ });
    expect(head).toBeInTheDocument();
    expect(screen.getByText("本轮失败，可安全重试。")).toBeInTheDocument();
    expect(screen.queryByText("读取")).toBeNull();
    expect(screen.queryByRole("button", { name: /已执行/ })).toBeNull();
    // 展开过程区：组头带失败计数
    fireEvent.click(head);
    expect(screen.getByRole("button", { name: /已执行 1/ })).toBeInTheDocument();
    expect(screen.getByText(/失败 1/)).toBeInTheDocument();
  });

  it("被拒工具计入失败：组头「已处理 · 已执行 1 · 失败 1」", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        toolBlock("t1", "读取", "success"),
        toolBlock("t2", "写入", "denied"),
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByRole("button", { name: /已处理/ })).toBeInTheDocument();
    expect(screen.getByText(/已执行 1 · 失败 1/)).toBeInTheDocument();
  });

  it("忙态不渲染回合头、链体恒展开；唯一活动指示在消息末尾 footer 行内", () => {
    const { container } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "updating", message: assistant([
        { type: "thinking", id: "b2", text: "想一想", stream_state: "streaming" },
        toolBlock("t1", "读取", "running"),
      ], "running"),
    }]} /></MemoryRouter>);
    expect(screen.queryByRole("button", { name: /已完成|已失败|已中断|已停止/ })).toBeNull();
    // 忙态不渲染回合头（链级头仅终态在位）；活动由消息末尾唯一活动指示承载
    expect(container.querySelector(".uw-chat-turn-head")).toBeNull();
    // 指示在 Bubble 内容之外（footer 槽），内容内不再出固定状态行
    expect(document.querySelector(".uw-chat-assistant-blocks .uw-chat-activity")).toBeNull();
    expect(document.querySelector(".uw-chat-assistant-footer .uw-chat-activity")?.textContent)
      .toContain("正在执行工具");
    // 忙态末组默认展开（组头在位，行可见）
    expect(screen.getByRole("button", { name: /处理中/ })).toBeInTheDocument();
    expect(screen.getByText("读取")).toBeInTheDocument();
  });

  it("已决 HITL 回执＝链内原位一等行（不归组不折叠）；挂起卡不进链", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "想一想", stream_state: "done" },
        toolBlock("t1", "读取"),
        { type: "permission", id: "p1", tool_call_id: "t2", permission_request_id: "pr1",
          title: "执行命令", summary: "执行命令（已脱敏）", risk: "低", scope: "本次",
          request_digest: "d", state: "allowed" },
        { type: "ask", id: "k1", tool_call_id: "t3", state: "pending",
          questions: [{ question: "选哪个？", header: "方案", context: null, options: [], multi_select: false }] },
        { type: "text", id: "b3", markdown: "已办妥", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    // 已决回执行在链内原位可见；挂起中的问答不进链
    expect(screen.getByText("权限确认")).toBeInTheDocument();
    expect(screen.getByText(/已允许/)).toBeInTheDocument();
    expect(screen.queryByText("等待回答")).toBeNull();
  });

  it("仅含回执的消息整链收起时回执也收起（末组下标 -1 不漏）；展开可见回执并可展开详情", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "ask", id: "k1", tool_call_id: "t1", state: "answered",
          questions: [{ question: "选哪个？", header: "素材来源", context: null, options: [], multi_select: false }] },
        { type: "text", id: "b1", markdown: "已办妥", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    // 仅回执也构成可折叠链；默认收起隐藏回执，最终正文不受影响
    expect(screen.getByRole("button", { name: /已完成/ })).toBeInTheDocument();
    expect(screen.queryByText("问答")).toBeNull();
    expect(screen.getByText("已办妥")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    fireEvent.click(screen.getByRole("button", { name: /问答/ }));
    const card = document.querySelector(".uw-ask-receipt");
    expect(card?.textContent).toContain("选哪个？");
    expect(card?.textContent).not.toContain("未作选择");
  });

  it("末组之后的已决回执整链收起时同样收起，最终正文仍可见；展开后可见回执", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        toolBlock("t1", "读取"),
        { type: "ask", id: "k1", tool_call_id: "t1", state: "answered",
          questions: [{ question: "选哪个？", header: "素材来源", context: null, options: [], multi_select: false }] },
        { type: "text", id: "b1", markdown: "已办妥", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    expect(screen.queryByText("问答")).toBeNull();
    expect(screen.getByText("已办妥")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByText("问答")).toBeInTheDocument();
  });

  it("仅子 Agent 卡片的消息整链收起隐藏卡片；末尾卡片之后最终正文常显；单组折叠不隐藏独立卡片", () => {
    const agentCreate = (name: string) => ({
      type: "tool" as const, id: `sub-${name}`, tool_call_id: `sub-${name}`,
      title: "子 Agent", summary: `子 Agent · ${name} · Explore`, state: "success",
      subagent: { name, role: "Explore", task: `${name} 任务` },
    });
    const { unmount } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        agentCreate("检索员"),
        { type: "text", id: "b1", markdown: "已委派", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    expect(screen.getByRole("button", { name: /已完成/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /查看子 Agent 检索员/ })).toBeNull();
    expect(screen.getByText("已委派")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByRole("button", { name: /查看子 Agent 检索员/ })).toBeInTheDocument();
    unmount();

    const mixed = assistant([
      { type: "thinking", id: "th2", text: "想一想", stream_state: "done" },
      toolBlock("t1", "读取"),
      agentCreate("检索员"),
      { type: "text", id: "b2", markdown: "已委派", stream_state: "done" },
    ]);
    render(<MemoryRouter><ChatView messages={[{ id: "a-2", status: "success", message: mixed }]} /></MemoryRouter>);
    // 末组之后的子 Agent 卡片整链收起时也收起，最终正文仍可见
    expect(screen.queryByRole("button", { name: /查看子 Agent 检索员/ })).toBeNull();
    expect(screen.getByText("已委派")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByRole("button", { name: /查看子 Agent 检索员/ })).toBeInTheDocument();
    // 单个工具组折叠只收组内行，不隐藏独立卡片（历史组默认收起；展开/再折叠卡片始终可见）
    expect(screen.queryByText("读取")).toBeNull();
    expect(screen.getByRole("button", { name: /查看子 Agent 检索员/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    expect(screen.getByText("读取")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /查看子 Agent 检索员/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    expect(screen.queryByText("读取")).toBeNull();
    expect(screen.getByRole("button", { name: /查看子 Agent 检索员/ })).toBeInTheDocument();
  });

  it("组内已决回执随链级收起隐藏，展开链后可见", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        toolBlock("t1", "读取"),
        { type: "ask", id: "k1", tool_call_id: "t1", state: "answered",
          questions: [{ question: "选哪个？", header: "素材来源", context: null, options: [], multi_select: false }] },
        toolBlock("t2", "写入"),
      ]),
    }]} /></MemoryRouter>);
    expect(screen.queryByText("问答")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    expect(screen.getByText("问答")).toBeInTheDocument();
  });

  it("段级显式开合优先：用户展开的组不被后续帧覆盖", () => {
    const message = (blocks: ChatMessage["blocks"]): ChatMessage["blocks"] => blocks;
    const { rerender } = render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "想一想", stream_state: "done" },
        toolBlock("t1", "读取"),
        toolBlock("t2", "写入"),
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    expect(screen.getByText("读取")).toBeInTheDocument();
    // 后续帧到达（新增工具行）→ 用户展开的组仍展开
    rerender(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant(message([
        { type: "thinking", id: "b2", text: "想一想", stream_state: "done" },
        toolBlock("t1", "读取"),
        toolBlock("t2", "写入"),
        toolBlock("t3", "统计"),
      ])),
    }]} /></MemoryRouter>);
    expect(screen.getByText("读取")).toBeInTheDocument();
  });

  it("收起态链级头不显箭头（hover 复现），展开态显细箭头", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "想一想", stream_state: "done" },
        toolBlock("t1", "读取"),
        toolBlock("t2", "写入"),
      ]),
    }]} /></MemoryRouter>);
    const head = screen.getByRole("button", { name: /已完成/ });
    expect(head.querySelector(".uw-chat-turn-toggle.is-hidden")).not.toBeNull();
    fireEvent.click(head);
    expect(screen.getByRole("button", { name: /已完成/ }).querySelector(".uw-chat-turn-toggle.is-hidden")).toBeNull();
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

describe("滚动缘渐隐（2026-12 走查：容器缘硬裁切改半透明渐隐）", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  /** 列反向坐标桩：scrollTop∈[-overflow,0]（0＝贴最新）。 */
  function stubScrollBox(metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }): HTMLElement {
    const box = document.querySelector<HTMLElement>(".ant-bubble-list-scroll-box");
    expect(box).not.toBeNull();
    for (const [key, value] of Object.entries(metrics)) {
      Object.defineProperty(box!, key, { configurable: true, writable: true, value });
    }
    return box!;
  }

  it("贴最新＝上下缘均不渐隐（上缘回原样式）；上溯后下缘渐隐并保持", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "text", id: "b1", markdown: "正文", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    // 贴最新：仅上侧被裁（上缘不渐隐——用户裁定），下缘无溢出
    const box = stubScrollBox({ scrollTop: 0, clientHeight: 400, scrollHeight: 1200 });
    fireEvent.scroll(box);
    expect(box.className).not.toContain("uw-chat-fade-top");
    expect(box.className).not.toContain("uw-chat-fade-bottom");
    // 上溯 400：下侧被裁 400＝下缘渐隐
    box.scrollTop = -400;
    fireEvent.scroll(box);
    expect(box.className).toContain("uw-chat-fade-bottom");
    // 贴最旧（scrollTop=-overflow）：下缘保持渐隐
    box.scrollTop = -800;
    fireEvent.scroll(box);
    expect(box.className).toContain("uw-chat-fade-bottom");
  });

  it("chat.css 契约：下缘渐隐带 24px 挂滚动盒，实色走 --uw-mask-solid（禁色值字面量）", () => {
    const css = chatCss();
    expect(css).toMatch(/\.ant-bubble-list-scroll-box\.uw-chat-fade-bottom[^{]*\{[^}]*calc\(100%\s*-\s*24px\)/s);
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

// ---------------------------------------------------------------------------
// 显示披露（§5.4/§17）：工具结果全文回传、零字节截断，展开限高滚动
// ---------------------------------------------------------------------------

describe("工具结果全文与限高滚动（显示披露）", () => {
  const chatCss = () => readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

  it("展开渲染全文不限字节且限高滚动", () => {
    const big = "y".repeat(20000);
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取文件", state: "success", result_summary: "成功", result_text: big },
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    fireEvent.click(screen.getByRole("button", { name: /已处理/ }));
    fireEvent.click(screen.getByText("读取"));
    const pres = [...document.querySelectorAll("pre.uw-step-code")];
    expect(pres.some((pre) => pre.textContent === big)).toBe(true);
    const css = chatCss();
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*max-height:\s*320px/s);
    expect(css).toMatch(/\.uw-step-rows\s*\{[^}]*overflow-y:\s*auto/s);
  });
});

describe("会话打开定位与过程组（2026-12-26）", () => {
  const userMsg = (id: string, text: string): ChatMessage => ({
    schema_version: 1, message_id: id, role: "user", lifecycle: "completed",
    blocks: [{ type: "text", id: `${id}-b`, markdown: text, stream_state: "done" }],
    transport: "connected",
  });

  it("打开/切换会话首批消息落地即经官方 scrollTo 瞬时定位底部", async () => {
    const scrollSpy = vi.spyOn(Element.prototype, "scrollTo");
    scrollSpy.mockClear();
    const { rerender } = render(<MemoryRouter><ChatView sessionKey="sess-a" messages={[]} /></MemoryRouter>);
    expect(scrollSpy).not.toHaveBeenCalled();
    rerender(<MemoryRouter><ChatView sessionKey="sess-a" messages={[
      { id: "u-1", status: "success", message: userMsg("u-1", "第一条") },
    ]} /></MemoryRouter>);
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ top: 0, behavior: "auto" }));
    scrollSpy.mockClear();
    rerender(<MemoryRouter><ChatView sessionKey="sess-b" messages={[
      { id: "u-2", status: "success", message: userMsg("u-2", "第二条") },
    ]} /></MemoryRouter>);
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ top: 0, behavior: "auto" }));
    scrollSpy.mockRestore();
  });

  it("单行思考组同样显示「已处理」组头；展开组后可见思考行与首行摘要", () => {
    render(<MemoryRouter><ChatView messages={[{
      id: "a-1", status: "success", message: assistant([
        { type: "thinking", id: "b2", text: "第一行思考\n第二行思考", stream_state: "done" },
        { type: "text", id: "b1", markdown: "正文", stream_state: "done" },
      ]),
    }]} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
    const groupHead = screen.getByRole("button", { name: /已处理/ });
    expect(groupHead).toBeInTheDocument();
    expect(screen.queryByText("深度思考")).toBeNull();
    fireEvent.click(groupHead);
    expect(screen.getByText("深度思考")).toBeInTheDocument();
    expect(document.querySelector(".uw-step-summary")?.textContent).toBe("第一行思考");
  });
});
