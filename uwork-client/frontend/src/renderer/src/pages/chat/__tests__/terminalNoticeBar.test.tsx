/** 发送框上方待处理终态提示条与待处理归类（2026-12-15 提示条整改；设计 client-ui §5）。 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MessageInfo } from "@ant-design/x-sdk";
import { TerminalNoticeBar } from "../TerminalNoticeBar";
import { pendingTerminalOf } from "../pendingTerminal";
import type { PendingTerminal } from "../pendingTerminal";
import type { ChatItem } from "../model";
import type { ChatMessage } from "../UWorkChatProvider";

const chatItem = (overrides: Partial<ChatItem> = {}): ChatItem => ({
  key: "a-1",
  role: "assistant",
  message_id: "a-1",
  reply_id: "a-1",
  lifecycle: "error",
  blocks: [],
  transport: "connected",
  ...overrides,
});

const userItem = (): ChatItem => chatItem({
  key: "u-1",
  role: "user",
  message_id: "u-1",
  reply_id: undefined,
  lifecycle: "completed",
  blocks: [{ type: "text", id: "ub", markdown: "请处理", stream_state: "done" }],
});

const providerError = {
  error_type: "invalid_request" as const,
  suggestion: "check_request",
  provider_code: "GATEWAY_UPSTREAM_REJECTED",
  detail: "Access denied, please make sure your account is in good standing.",
};

describe("待处理终态提示条（2026-12-15）", () => {
  const failedPending = (): PendingTerminal => ({
    key: "a-1",
    item: chatItem({ terminal: { finished_reason: "error", provider_error: providerError } }),
    userItem: userItem(),
    kind: "failed",
  });

  it("供应商拒绝：结论标题＋建议，原文默认收起，展开详情见公开原文与业务码", async () => {
    render(<TerminalNoticeBar pending={failedPending()} onRetry={vi.fn()} onEdit={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("模型请求被供应商拒绝")).toBeInTheDocument();
    expect(screen.getByText("请检查模型配置与请求参数；若为供应商套餐或额度限制，请调整套餐或更换模型。")).toBeInTheDocument();
    expect(screen.queryByText(/Access denied/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "展开详情" }));
    expect(screen.getByText(/Access denied/)).toBeInTheDocument();
    expect(screen.getByText("业务码 GATEWAY_UPSTREAM_REJECTED")).toBeInTheDocument();
  });

  it("失败动作：重试为主、编辑后重发为次；关闭按钮触发回调", async () => {
    const onRetry = vi.fn();
    const onEdit = vi.fn();
    const onDismiss = vi.fn();
    render(<TerminalNoticeBar pending={failedPending()} onRetry={onRetry} onEdit={onEdit} onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await userEvent.click(screen.getByRole("button", { name: "编辑后重发" }));
    await userEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("插件 hooks 拒绝发送：提示条透出拒绝原因", () => {
    const pending: PendingTerminal = {
      key: "a-deny",
      item: chatItem({
        reply_id: undefined,
        terminal: {
          finished_reason: "error",
          stop_reason: "HOOKS_REQUEST_DENIED",
          detail: "禁止提交密钥",
        },
      }),
      userItem: userItem(),
      kind: "failed",
    };
    render(<TerminalNoticeBar pending={pending} onRetry={vi.fn()} onDismiss={vi.fn()} />);
    expect(screen.getByText("本次请求被拒绝：禁止提交密钥")).toBeInTheDocument();
  });

  it("积分不足类未获准入：说明取业务码短句，另给「查看额度」入口", async () => {
    const onOpenBilling = vi.fn();
    const pending: PendingTerminal = {
      key: "a-2",
      item: chatItem({
        lifecycle: "admission_rejected",
        terminal: { finished_reason: "error", stop_reason: "BILLING_INSUFFICIENT_CREDIT" },
      }),
      userItem: userItem(),
      kind: "failed",
    };
    render(<TerminalNoticeBar
      pending={pending}
      onRetry={vi.fn()}
      onEdit={vi.fn()}
      onOpenBilling={onOpenBilling}
      onDismiss={vi.fn()}
    />);
    // 平台欠费/额度用尽属「模型不可用」四类：主文案统一，说明保留业务码短句并给「查看额度」
    expect(screen.getByText("模型不可用，请尝试切换模型")).toBeInTheDocument();
    expect(screen.getByText("积分不足，请先补充积分。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "查看额度" }));
    expect(onOpenBilling).toHaveBeenCalledTimes(1);
  });

  it("模型不可用四类统一主文案：模型未就绪/供应商限流/凭证失效", () => {
    const cases: PendingTerminal[] = [
      {
        key: "a-model",
        item: chatItem({
          lifecycle: "admission_rejected",
          terminal: { finished_reason: "error", stop_reason: "MODEL_NOT_READY" },
        }),
        userItem: userItem(),
        kind: "failed",
      },
      {
        key: "a-rate",
        item: chatItem({
          terminal: {
            finished_reason: "error",
            provider_error: {
              error_type: "rate_limit",
              suggestion: "retry_later",
              provider_code: "GATEWAY_UPSTREAM_REJECTED",
              detail: "429 Too Many Requests",
            },
          },
        }),
        userItem: userItem(),
        kind: "failed",
      },
      {
        key: "a-cred",
        item: chatItem({
          terminal: {
            finished_reason: "error",
            provider_error: {
              error_type: "authentication",
              suggestion: "check_credential",
              provider_code: "401",
              detail: "invalid api key",
            },
          },
        }),
        userItem: userItem(),
        kind: "failed",
      },
    ];
    for (const pending of cases) {
      const { unmount } = render(<TerminalNoticeBar pending={pending} onDismiss={vi.fn()} />);
      expect(screen.getByText("模型不可用，请尝试切换模型")).toBeInTheDocument();
      unmount();
    }
  });

  it("发送结果待核对只给「核对」；准入待核对只给「重新核对」", async () => {
    const onReconcile = vi.fn();
    const { rerender } = render(
      <TerminalNoticeBar
        pending={{
          key: "a-3",
          item: chatItem({ terminal: { finished_reason: "error", stop_reason: "CHAT_RESULT_UNKNOWN" } }),
          userItem: userItem(),
          kind: "result_unknown",
        }}
        onReconcile={onReconcile}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /重\s*试/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /核\s*对/ }));
    expect(onReconcile).toHaveBeenCalledTimes(1);

    const onRecheck = vi.fn();
    rerender(
      <TerminalNoticeBar
        pending={{
          key: "a-4",
          item: chatItem({ terminal: { finished_reason: "admission_unknown", stop_reason: "CHAT_ADMISSION_UNKNOWN" } }),
          userItem: null,
          kind: "admission_unknown",
        }}
        onRecheck={onRecheck}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "编辑后重发" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重新核对" }));
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });
});

describe("待处理终态归类（pendingTerminalOf）", () => {
  const info = (id: string, message: ChatMessage): MessageInfo<ChatMessage> => ({
    id, status: "success", message,
  });
  const userMessage = (id: string): ChatMessage => ({
    schema_version: 1, message_id: id, role: "user", lifecycle: "completed",
    blocks: [{ type: "text", id: `${id}-b`, markdown: "问题", stream_state: "done" }],
    transport: "connected",
  });
  const assistantMessage = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
    schema_version: 1, message_id: "a-1", reply_id: "a-1", role: "assistant",
    lifecycle: "error", blocks: [], transport: "connected", ...overrides,
  });

  it("最后一条助手消息为失败终态时给出待处理与前置用户消息", () => {
    const pending = pendingTerminalOf([
      info("u-1", userMessage("u-1")),
      info("a-1", assistantMessage({ terminal: { finished_reason: "error", stop_reason: "CHAT_DISPATCH_ORPHANED" } })),
    ]);
    expect(pending?.key).toBe("a-1");
    expect(pending?.kind).toBe("failed");
    expect(pending?.userItem?.message_id).toBe("u-1");
  });

  it("新一轮进行中（最后一条助手消息非终态）不给待处理", () => {
    const pending = pendingTerminalOf([
      info("u-1", userMessage("u-1")),
      info("a-1", assistantMessage({ terminal: { finished_reason: "error" } })),
      info("u-2", userMessage("u-2")),
      info("a-2", assistantMessage({ message_id: "a-2", reply_id: "a-2", lifecycle: "running" })),
    ]);
    expect(pending).toBeNull();
  });

  it("成功终态不给待处理；unknown 发送归类为待核对", () => {
    expect(pendingTerminalOf([
      info("u-1", userMessage("u-1")),
      info("a-1", assistantMessage({ lifecycle: "completed", terminal: { finished_reason: "completed" } })),
    ])).toBeNull();
    const pending = pendingTerminalOf([
      info("u-1", userMessage("u-1")),
      info("a-1", assistantMessage({ terminal: { finished_reason: "error", stop_reason: "CHAT_RESULT_UNKNOWN" } })),
    ]);
    expect(pending?.kind).toBe("result_unknown");
  });
});
