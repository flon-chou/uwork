/** 全 LLM 消息 footer 与系统结束说明（W7a/W7b/W9；设计 §11.17.8、client-ui §5）。 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AssistantFooter, AssistantMessageView } from "../blocks/Blocks";
import type { ChatItem } from "../model";

const item = (overrides: Partial<ChatItem> = {}): ChatItem => ({
  key: "reply:r-1",
  role: "assistant",
  message_id: "r-1",
  reply_id: "r-1",
  lifecycle: "error",
  terminal: { finished_reason: "error", stop_reason: "CHAT_DISPATCH_ORPHANED" },
  blocks: [],
  transport: "connected",
  ...overrides,
});

describe("系统结束说明（W7a）", () => {
  it("失败且无模型正文：气泡内一行弱化结论，给原因与真实结束时间", () => {
    render(<AssistantMessageView item={item()} extras={{ lifecycle: "error", terminalAt: "2026-12-08T02:03:04+00:00" }} />);
    const notice = document.querySelector("[data-system-end]");
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("本轮已丢失，请重试。");
    expect(notice?.textContent).toMatch(/结束于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it("供应商错误：结论用本地化标题，技术详情默认收起、点「详情」就地展开", async () => {
    const providerError = {
      error_type: "invalid_request" as const,
      suggestion: "check_request",
      provider_code: "GATEWAY_UPSTREAM_REJECTED",
      detail: "Access denied, please make sure your account is in good standing.",
    };
    render(<AssistantMessageView
      item={item({ terminal: { finished_reason: "error", stop_reason: "CHAT_UPSTREAM_FAILED", provider_error: providerError } })}
      extras={{ lifecycle: "error", terminalAt: "2026-12-08T02:03:04+00:00" }}
    />);
    const notice = document.querySelector("[data-system-end]");
    expect(notice?.textContent).toContain("本轮失败：模型请求被供应商拒绝");
    expect(notice?.textContent).not.toContain("Access denied");
    await userEvent.click(screen.getByRole("button", { name: "详情" }));
    expect(document.querySelector("[data-system-end]")?.textContent).toContain("Access denied");
    expect(document.querySelector("[data-system-end]")?.textContent).toContain("业务码 GATEWAY_UPSTREAM_REJECTED");
    expect(document.querySelector("[data-system-end]")?.textContent).toContain("请检查模型配置与请求参数");
  });

  it("未获准入：显示真实拒绝原因与结束时间", () => {
    render(<AssistantMessageView
      item={item({
        lifecycle: "admission_rejected",
        terminal: { finished_reason: "error", stop_reason: "BILLING_CONCURRENCY_LIMIT" },
      })}
      extras={{ lifecycle: "admission_rejected", terminalAt: "2026-12-08T02:03:04+00:00" }}
    />);
    const notice = document.querySelector("[data-system-end]");
    expect(notice?.textContent).toContain("本轮未获准入：并发名额已满，请稍后重试。");
    expect(notice?.textContent).toMatch(/结束于 \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  });

  it("终态缺记录：不猜时间，明示未记录", () => {
    render(<AssistantMessageView item={item()} extras={{ lifecycle: "error", terminalAt: null }} />);
    expect(document.querySelector("[data-system-end]")?.textContent).toContain("结束时间未记录");
  });

  it("有模型最终正文：不产出系统结束说明，且不隐藏已有输出", () => {
    render(<AssistantMessageView item={item({
      lifecycle: "error",
      blocks: [{ type: "text", id: "b1", markdown: "我已完成前半部分", stream_state: "done" }],
    })} extras={{ lifecycle: "error", terminalAt: "2026-12-08T02:03:04+00:00" }} />);
    expect(document.querySelector("[data-system-end]")).toBeNull();
    expect(screen.getByText("我已完成前半部分")).toBeInTheDocument();
  });

  it("进行中不产出系统结束说明", () => {
    render(<AssistantMessageView item={item({ lifecycle: "running", terminal: undefined })} />);
    expect(document.querySelector("[data-system-end]")).toBeNull();
  });
});

describe("全 LLM 消息 footer（W7b）", () => {
  it("失败终态不在 footer 给重试/编辑（动作迁至发送框上方提示条）", () => {
    render(<AssistantFooter item={item()} />);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑后重发" })).toBeNull();
    expect(document.querySelector(".uw-chat-end-time")).not.toBeNull();
  });

  it("运行态 footer 行只显示活动指示（替代复制位）：不显示复制、结束时间与核对入口", () => {
    const onReconcile = vi.fn();
    render(<AssistantFooter
      item={item({
        lifecycle: "running", terminal: undefined,
        blocks: [{ type: "text", id: "b1", markdown: "流式正文", stream_state: "streaming" }],
      })}
      extras={{ lifecycle: "running", pendingStage: "thinking" }}
      terminalActions={{ onReconcile }}
    />);
    const footer = document.querySelector(".uw-chat-assistant-footer");
    expect(footer?.querySelectorAll(".uw-chat-footer-row")).toHaveLength(1);
    expect(footer?.querySelector(".uw-chat-activity")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "复制回复" })).toBeNull();
    expect(screen.queryByRole("button", { name: "核对" })).toBeNull();
    expect(footer?.querySelector(".uw-chat-end-time")).toBeNull();
    // 不再有独立于 footer 行的活动行：活动指示直接在唯一 footer 行内
    expect(footer?.querySelector(".uw-chat-activity")?.parentElement).toBe(
      footer?.querySelector(".uw-chat-footer-row"),
    );
  });

  it("等待态同样只显示活动指示，不给复制/核对/结束时间", () => {
    render(<AssistantFooter
      item={item({
        lifecycle: "awaiting_permission", terminal: undefined,
        blocks: [{ type: "text", id: "b1", markdown: "已有正文", stream_state: "done" }],
      })}
      terminalActions={{ onReconcile: vi.fn() }}
    />);
    expect(document.querySelector(".uw-chat-activity")?.textContent).toContain("等待工具确认");
    expect(screen.queryByRole("button", { name: "复制回复" })).toBeNull();
    expect(screen.queryByRole("button", { name: "核对" })).toBeNull();
    expect(document.querySelector(".uw-chat-end-time")).toBeNull();
  });

  it("终态才显示复制（有正文时）＋核对入口＋结束时间", () => {
    const onReconcile = vi.fn();
    render(<AssistantFooter
      item={item({
        lifecycle: "completed",
        terminal: { finished_reason: "completed" },
        blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
      })}
      extras={{ lifecycle: "completed", terminalAt: "2026-12-08T02:03:04+00:00" }}
      terminalActions={{ onReconcile }}
    />);
    expect(screen.getByRole("button", { name: "复制回复" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "核对" })).toBeInTheDocument();
    expect(document.querySelector(".uw-chat-end-time")?.textContent).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(document.querySelector(".uw-chat-activity")).toBeNull();
  });

  it("成功终态同样有复制与真实结束时间", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<AssistantFooter item={item({
      lifecycle: "completed",
      terminal: { finished_reason: "completed" },
      blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
    })} extras={{ lifecycle: "completed", terminalAt: "2026-12-08T02:03:04+00:00" }} />);
    await userEvent.click(screen.getByRole("button", { name: "复制回复" }));
    expect(writeText).toHaveBeenCalledWith("已完成");
    expect(screen.getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)).toBeInTheDocument();
  });

  it("无模型正文时不提供复制（不复制思考/工具参数/系统说明）", () => {
    render(<AssistantFooter item={item({
      lifecycle: "completed",
      terminal: { finished_reason: "completed" },
      blocks: [{ type: "thinking", id: "t1", text: "内部思考", stream_state: "done" }],
    })} extras={{ lifecycle: "completed", terminalAt: "2026-12-08T02:03:04+00:00" }} />);
    expect(screen.queryByRole("button", { name: "复制回复" })).toBeNull();
  });

  it("等待/运行态不显示结束时间", () => {
    render(<AssistantFooter item={item({ lifecycle: "awaiting_external_result", terminal: undefined })} />);
    expect(screen.queryByText(/结束时间未记录/)).toBeNull();
    expect(document.querySelector(".uw-chat-end-time")).toBeNull();
  });

  it("unknown 发送只给「核对」；准入未知只给「重新核对」", async () => {
    const onReconcile = vi.fn();
    const { rerender } = render(<AssistantFooter
      item={item({ terminal: { finished_reason: "error", stop_reason: "CHAT_RESULT_UNKNOWN" } })}
      terminalActions={{ onReconcile }}
    />);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "核对" }));
    expect(onReconcile).toHaveBeenCalledTimes(1);

    const onRecheck = vi.fn();
    rerender(<AssistantFooter
      item={item({ terminal: { finished_reason: "admission_unknown", stop_reason: "CHAT_ADMISSION_UNKNOWN" } })}
      terminalActions={{ onRecheck }}
    />);
    expect(screen.queryByRole("button", { name: "编辑后重发" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新核对" }));
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });
});

describe("消息外活动指示（W9）", () => {
  it("排队/准备/思考阶段文案随真实事实切换", () => {
    const { rerender } = render(<AssistantFooter
      item={item({ lifecycle: "running", terminal: undefined, transport: "connected" })}
      extras={{ lifecycle: "running", pendingStage: "queued" }}
    />);
    expect(screen.getByRole("status").textContent).toContain("排队中");
    rerender(<AssistantFooter
      item={item({ lifecycle: "running", terminal: undefined, transport: "connected" })}
      extras={{ lifecycle: "running", pendingStage: "preparing" }}
    />);
    expect(screen.getByRole("status").textContent).toContain("准备工具与连接器");
    rerender(<AssistantFooter
      item={item({ lifecycle: "running", terminal: undefined, transport: "connected" })}
      extras={{ lifecycle: "running", pendingStage: "thinking" }}
    />);
    expect(screen.getByRole("status").textContent).toContain("思考中");
  });

  it("工具/正文/思考按真实块事实切换；无事实为中性「处理中」", () => {
    const running = (blocks: ChatItem["blocks"]): ChatItem =>
      item({ lifecycle: "running", terminal: undefined, blocks });
    const { rerender } = render(<AssistantFooter item={running([
      { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "", state: "running" },
    ])} />);
    expect(screen.getByRole("status").textContent).toContain("正在执行工具");
    rerender(<AssistantFooter item={running([
      { type: "text", id: "b1", markdown: "生成", stream_state: "streaming" },
    ])} />);
    expect(screen.getByRole("status").textContent).toContain("正在生成回答");
    rerender(<AssistantFooter item={running([
      { type: "thinking", id: "k1", text: "想", stream_state: "streaming" },
    ])} />);
    expect(screen.getByRole("status").textContent).toContain("正在思考");
    rerender(<AssistantFooter item={running([])} />);
    expect(screen.getByRole("status").textContent).toContain("处理中");
  });

  it("活动指示＝原子轨道图标＋阶段文案（非纯动画图标）", () => {
    render(<AssistantFooter item={item({ lifecycle: "running", terminal: undefined, blocks: [] })} />);
    const status = screen.getByRole("status");
    expect(status.querySelector(".uw-chat-activity-icon.is-running .uw-chat-activity-atom")).not.toBeNull();
    // 原 path 与水平镜像取并集补齐右上角缺口（线条连续）
    expect(status.querySelectorAll(".uw-chat-activity-icon.is-running .uw-chat-activity-atom-shape path")).toHaveLength(2);
    expect(status.querySelector(".uw-chat-activity-icon.is-running .uw-chat-activity-orbit-dot")).not.toBeNull();
    expect(status.querySelector(".uw-chat-activity-icon.is-running .uw-chat-activity-shine-band")).not.toBeNull();
    expect(status.querySelector(".uw-chat-activity-text")?.textContent).toBe("处理中");
  });

  it("等待为静态图标；断线如实显示；终态移除指示", () => {
    const { rerender } = render(<AssistantFooter
      item={item({ lifecycle: "awaiting_permission", terminal: undefined })}
    />);
    expect(screen.getByRole("status").textContent).toContain("等待工具确认");
    expect(document.querySelector(".uw-chat-activity .uw-chat-activity-icon.is-muted")).not.toBeNull();

    rerender(<AssistantFooter
      item={item({ lifecycle: "running", terminal: undefined, transport: "offline" })}
    />);
    expect(screen.getByRole("status").textContent).toContain("连接已断开");

    rerender(<AssistantFooter item={item()} />);
    expect(document.querySelector(".uw-chat-activity")).toBeNull();
  });

  it("指示在内容外下方且与正文间距 8px（chat.css 契约）", () => {
    render(<AssistantFooter item={item({ lifecycle: "running", terminal: undefined })} />);
    const footer = document.querySelector(".uw-chat-assistant-footer");
    expect(footer).not.toBeNull();
    expect(footer?.closest(".uw-chat-assistant-blocks")).toBeNull(); // 不在消息内容内
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const css = require("node:fs").readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8") as string;
    expect(css).toMatch(/\.uw-chat-assistant-footer\s*\{[^}]*margin-top:\s*var\(--uw-space-2\)/s);
    expect(css).toMatch(/\.uw-chat-assistant-bubble\s+\.ant-bubble-footer\s*\{[^}]*margin-block-start:\s*0/s);
    expect(css).toMatch(/\.uw-chat-activity\s*\{[^}]*color:\s*var\(--uw-text-secondary\)/s);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.uw-chat-activity-icon\.is-running \.uw-chat-activity-orbit-dot[^{]*\{[^}]*animation:\s*none/s);
    expect(css).toMatch(/\.uw-chat-activity-icon\.is-running \.uw-chat-activity-orbit-dot\s*\{[^}]*animation:\s*uw-chat-atom-orbit 1\.6s linear infinite/s);
    expect(css).toMatch(/\.uw-chat-activity-icon\.is-running \.uw-chat-activity-shine-band\s*\{[^}]*animation:\s*uw-chat-atom-shine/s);
    expect(css).toMatch(/\.uw-chat-activity-icon\.is-running \.uw-chat-activity-atom-shape\s*\{[^}]*animation:\s*uw-chat-atom-breathe/s);
  });
});

describe("消息级分支入口（US-CLI-215）", () => {
  it("完成且有模型正文的助手消息显示分支图标，点击触发 onBranch", async () => {
    const onBranch = vi.fn();
    render(<AssistantFooter
      item={item({
        lifecycle: "completed",
        terminal: { finished_reason: "completed" },
        blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
      })}
      extras={{ lifecycle: "completed", terminalAt: "2026-12-08T02:03:04+00:00" }}
      onBranch={onBranch}
    />);
    const button = screen.getByRole("button", { name: "从此处创建新的分支任务" });
    expect(button).toBeInTheDocument();
    await userEvent.click(button);
    expect(onBranch).toHaveBeenCalledTimes(1);
  });

  it("失败/中断/无正文/运行态不显示分支入口", () => {
    const onBranch = vi.fn();
    const cases: Array<Partial<ChatItem>> = [
      { lifecycle: "error", terminal: { finished_reason: "error" }, blocks: [{ type: "text", id: "b1", markdown: "失败前", stream_state: "done" }] },
      { lifecycle: "interrupted", terminal: { finished_reason: "interrupted" }, blocks: [{ type: "text", id: "b1", markdown: "中断前", stream_state: "done" }] },
      { lifecycle: "completed", terminal: { finished_reason: "completed" }, blocks: [{ type: "thinking", id: "t1", text: "仅在思考", stream_state: "done" }] },
      { lifecycle: "running", terminal: undefined, blocks: [{ type: "text", id: "b1", markdown: "进行中", stream_state: "streaming" }] },
    ];
    for (const overrides of cases) {
      const { unmount } = render(
        <AssistantFooter item={item(overrides)} onBranch={onBranch} />,
      );
      expect(screen.queryByRole("button", { name: "从此处创建新的分支任务" })).toBeNull();
      unmount();
    }
  });

  it("创建中禁用分支按钮且不重复触发", async () => {
    const onBranch = vi.fn();
    render(<AssistantFooter
      item={item({
        lifecycle: "completed",
        terminal: { finished_reason: "completed" },
        blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
      })}
      onBranch={onBranch}
      branching
    />);
    const button = screen.getByRole("button", { name: "从此处创建新的分支任务" });
    expect(button).toBeDisabled();
    await userEvent.click(button);
    expect(onBranch).not.toHaveBeenCalled();
  });

  it("footer 图标悬停显示 Tooltip 提示（复制、分支任务）", async () => {
    const onBranch = vi.fn();
    render(<AssistantFooter
      item={item({
        lifecycle: "completed",
        terminal: { finished_reason: "completed" },
        blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
      })}
      onBranch={onBranch}
    />);
    const copy = screen.getByRole("button", { name: "复制回复" });
    await userEvent.hover(copy);
    await waitFor(() => expect(screen.getByText("复制")).toBeInTheDocument());
    await userEvent.unhover(copy);
    const branch = screen.getByRole("button", { name: "从此处创建新的分支任务" });
    await userEvent.hover(branch);
    await waitFor(() => {
      expect(screen.getByText("从此处创建新的分支任务")).toBeInTheDocument();
    });
  });
});
