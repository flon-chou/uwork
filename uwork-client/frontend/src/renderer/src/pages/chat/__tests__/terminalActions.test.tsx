/** 终态呈现（设计 §11.17.8；2026-12-15 提示条整改）：失败结论留在气泡内，动作迁至发送框上方提示条。 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssistantFooter, AssistantMessageView } from "../blocks/Blocks";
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

describe("失败终态（2026-12-15 提示条整改）", () => {
  it("气泡内保留一行结论；footer 不再承载重试/编辑按钮", () => {
    render(<AssistantMessageView item={failedItem()} extras={{ lifecycle: "error" }} />);
    expect(screen.getByText("本轮已丢失，请重试。")).toBeInTheDocument();
    expect(document.querySelector("[data-system-end]")?.textContent).not.toContain("系统结束说明");
    render(<AssistantFooter item={failedItem()} />);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑后重发" })).toBeNull();
  });
});

describe("发送后 5 秒可见阶段", () => {
  it("受理后未开轮在内容外指示「排队中」", () => {
    render(
      <AssistantFooter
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
    expect(screen.getByRole("status").textContent).toContain("排队中");
  });
});
