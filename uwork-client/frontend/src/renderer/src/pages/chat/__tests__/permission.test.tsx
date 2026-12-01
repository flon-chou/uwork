// 权限卡（2026-12-01 整改轮）：同 reply 逐请求独立卡、两键（拒绝/允许一次）、
// 全部决定后整包一次提交（官方 resume 原子校验）、hard deny 只读、防重复、到期仅供权威值。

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
  it("逐请求独立卡：逐卡只记决定，全部决定后一次整包提交（不逐卡发送）", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<PermissionCard blocks={[
      block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1" }),
      block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件", request_digest: "d2" }),
    ]} onSubmit={onSubmit} />);

    expect(screen.getByRole("region", { name: "权限确认" })).toHaveAttribute("data-count", "2");
    expect(screen.queryByRole("button", { name: "提交决定" })).toBeNull(); // 无独立提交按钮
    fireEvent.click(screen.getByRole("button", { name: "允许一次 读取文件" }));
    await waitFor(() => expect(onSubmit).not.toHaveBeenCalled()); // 部分集合不发（否则 409）
    fireEvent.click(screen.getByRole("button", { name: "拒绝 写入文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t1", request_digest: "d1", confirmed: true },
      { tool_call_id: "t2", request_digest: "d2", confirmed: false },
    ]);
  });

  it("hard deny（state=denied）只读展示策略拒绝，不显示任何决定动作", () => {
    render(<PermissionCard blocks={[block({ state: "denied" })]}
      onSubmit={vi.fn().mockResolvedValue(undefined)} />);
    expect(screen.queryByRole("button", { name: /允许一次/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^拒绝/ })).toBeNull();
    expect(screen.getByText("策略已拒绝")).toBeInTheDocument();
  });

  it("submitting 期间防重复且显示已派发", () => {
    render(<PermissionCard blocks={[block()]} submitting onSubmit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /允许一次/ })).toBeNull();
    expect(screen.getByText("决定已派发，等待执行确认…")).toBeInTheDocument();
  });

  it("仅权威 expires_at 存在时显示到期；头部保留打断入口", () => {
    const onInterrupt = vi.fn();
    const { rerender } = render(<PermissionCard blocks={[block()]} onSubmit={vi.fn()} onInterrupt={onInterrupt} />);
    expect(screen.queryByText(/到期/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打断当前轮" }));
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    rerender(<PermissionCard blocks={[block({ expires_at: "2026-11-30T10:00:00Z" })]}
      onSubmit={vi.fn()} onInterrupt={onInterrupt} />);
    expect(screen.getByText(/到期/)).toBeInTheDocument();
  });

  it("首块为 hard deny 时空闲聚焦落到后续 pending 块的首个决策按钮（复审 P2-1）", () => {
    vi.useFakeTimers();
    try {
      render(<PermissionCard blocks={[
        block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1", state: "denied" }),
        block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件" }),
      ]} onSubmit={vi.fn()} />);
      vi.advanceTimersByTime(300);
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "拒绝 写入文件" }));
    } finally {
      vi.useRealTimers();
    }
  });
});
