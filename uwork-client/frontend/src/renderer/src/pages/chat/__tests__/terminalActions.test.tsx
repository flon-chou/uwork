/** 失败终态双入口与发送后可见阶段（设计 §11.17.8；裁定 6/7）。 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AssistantMessageView } from "../blocks/Blocks";
import type { ChatItem } from "../model";

const failedItem = (): ChatItem => ({
  key: "reply:r-1",
  role: "assistant",
  message_id: "r-1",
  reply_id: "r-1",
  lifecycle: "error",
  terminal: { finished_reason: "error", stop_reason: "CHAT_DISPATCH_ORPHANED" },
  blocks: [],
  transport: "connected",
});

describe("失败终态双入口", () => {
  it("孤儿受理显示原因并给「重试」「编辑后重发」", async () => {
    const onRetry = vi.fn();
    const onEdit = vi.fn();
    render(
      <AssistantMessageView
        item={failedItem()}
        terminalActions={{ retryable: true, onRetry, onEdit }}
      />,
    );
    expect(await screen.findByText("本轮已丢失，请重试。")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await userEvent.click(screen.getByRole("button", { name: "编辑后重发" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

describe("发送后 5 秒可见阶段", () => {
  it("受理后未开轮显示排队中", () => {
    render(
      <AssistantMessageView
        item={{
          key: "placeholder:p-1",
          role: "assistant",
          message_id: "p-1",
          lifecycle: "running",
          blocks: [],
          transport: "connected",
        }}
        extras={{ lifecycle: "running", pendingStage: "queued" }}
      />,
    );
    expect(screen.getByText("排队中…")).toBeInTheDocument();
  });
});