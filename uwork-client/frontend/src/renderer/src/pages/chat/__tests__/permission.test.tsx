// Task 12 红测：权限卡（同 reply 多工具一面板一次提交、hard deny 无允许、防重复提交、
// 到期仅权威值显示）。

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PermissionCard } from "../PermissionCard";
import type { PermissionBlock } from "../UWorkChatProvider";

function block(overrides: Partial<PermissionBlock> = {}): PermissionBlock {
  return {
    type: "permission",
    id: "p1",
    tool_call_id: "t1",
    permission_request_id: "p1",
    title: "读取文件",
    summary: "读取文件（含目标参数 1 项，已脱敏）",
    risk: "读取本地文件内容",
    scope: "当前会话工作区",
    request_digest: "d1",
    state: "pending",
    expires_at: null,
    ...overrides,
  };
}

describe("PermissionCard", () => {
  it("同 reply 多工具渲染一个面板、逐工具选择且只有一次提交", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<PermissionCard blocks={[
      block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1" }),
      block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件" }),
    ]} onSubmit={onSubmit} />);

    expect(screen.getByRole("region", { name: "权限确认" })).toHaveAttribute("data-count", "2");
    // 未全部决定时提交不可用
    const submit = screen.getByRole("button", { name: "提交决定" });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "本次允许 读取文件" }));
    expect(submit).toBeDisabled(); // t2 未决定
    fireEvent.click(screen.getByRole("button", { name: "拒绝 写入文件" }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t1", request_digest: "d1", confirmed: true },
      { tool_call_id: "t2", request_digest: "d1", confirmed: false },
    ]);
  });

  it("hard deny（state=denied）不显示允许动作", () => {
    render(<PermissionCard blocks={[block({ state: "denied" })]}
      onSubmit={vi.fn().mockResolvedValue(undefined)} />);
    expect(screen.queryByRole("button", { name: /本次允许/ })).toBeNull();
    expect(screen.getByText("策略已拒绝该请求，无需决定")).toBeInTheDocument();
  });

  it("submitting 期间防重复且逐项显示已派发", () => {
    render(<PermissionCard blocks={[block()]} submitting onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "提交决定" })).toBeDisabled();
    expect(screen.getByText("决定已派发，等待执行确认…")).toBeInTheDocument();
  });

  it("仅权威 expires_at 存在时显示到期", () => {
    const { rerender } = render(<PermissionCard blocks={[block()]} onSubmit={vi.fn()} />);
    expect(screen.queryByText(/到期/)).toBeNull();
    rerender(<PermissionCard blocks={[block({ expires_at: "2026-11-30T10:00:00Z" })]}
      onSubmit={vi.fn()} />);
    expect(screen.getByText(/到期/)).toBeInTheDocument();
  });

  it("首块为 hard deny 时空闲聚焦落到后续 pending 块的决策按钮（复审 P2-1）", () => {
    vi.useFakeTimers();
    try {
      render(<PermissionCard blocks={[
        block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1", state: "denied" }),
        block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件" }),
      ]} onSubmit={vi.fn()} />);
      vi.advanceTimersByTime(300);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "本次允许 写入文件" }));
    } finally {
      vi.useRealTimers();
    }
  });
});
