// 权限卡（2026-12-06 权限契约整改）：同 reply 逐请求独立卡、两键（拒绝/允许一次）、
// 单卡决定即独立提交（官方部分确认合法）、hard deny 只读、单卡防重复、到期仅供权威值。

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  it("逐请求独立卡：单卡决定即独立提交单元素 decisions，不等其余卡", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<PermissionCard blocks={[
      block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1" }),
      block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件", request_digest: "d2" }),
    ]} onSubmit={onSubmit} />);

    expect(screen.getByRole("region", { name: "权限确认" })).toHaveAttribute("data-count", "2");
    expect(screen.queryByRole("button", { name: "提交决定" })).toBeNull(); // 无独立提交按钮
    fireEvent.click(screen.getByRole("button", { name: "允许一次 读取文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t1", request_digest: "d1", confirmed: true },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "拒绝 写入文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit).toHaveBeenLastCalledWith([
      { tool_call_id: "t2", request_digest: "d2", confirmed: false },
    ]);
  });

  it("单卡提交在途只锁本卡：本卡显示已派发，其余卡仍可交互", async () => {
    let release!: () => void;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<PermissionCard blocks={[
      block({ tool_call_id: "t1", permission_request_id: "p1", id: "p1" }),
      block({ tool_call_id: "t2", permission_request_id: "p2", id: "p2", title: "写入文件", request_digest: "d2" }),
    ]} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "允许一次 读取文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const item1 = screen.getByRole("article", { name: /权限请求 读取文件/ });
    expect(within(item1).queryByRole("button", { name: /允许一次/ })).toBeNull();
    expect(within(item1).getByText(/决定已派发/)).toBeInTheDocument();
    // 其余卡不等待整包：仍可独立决定
    fireEvent.click(screen.getByRole("button", { name: "允许一次 写入文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    release();
  });

  it("有 suggested_rules 时增「总是允许」：点击回传完整官方规则独立提交", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    // 回传即官方 PermissionRule 四字段（source 为规则来源标签，内核按官方边界校验）
    const rules = [{ tool_name: "Read", rule_content: "/workspace/**", behavior: "allow", source: "suggested" }];
    render(<PermissionCard blocks={[block({ suggested_rules: rules })]} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "总是允许 读取文件" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith([{
      tool_call_id: "t1", request_digest: "d1", confirmed: true, rules,
    }]);
  });

  it("无 suggested_rules 维持两键（不出现总是允许）", () => {
    render(<PermissionCard blocks={[block()]} onSubmit={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /总是允许/ })).toBeNull();
    expect(screen.getByRole("button", { name: "拒绝 读取文件" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "允许一次 读取文件" })).toBeInTheDocument();
  });

  it("hard deny（state=denied）只读展示策略拒绝，不显示任何决定动作", () => {
    render(<PermissionCard blocks={[block({ state: "denied" })]}
      onSubmit={vi.fn().mockResolvedValue(undefined)} />);
    expect(screen.queryByRole("button", { name: /允许一次/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^拒绝/ })).toBeNull();
    expect(screen.getByText("策略已拒绝")).toBeInTheDocument();
  });

  it("块已 submitting（广播证据）时防重复且显示已派发", () => {
    render(<PermissionCard blocks={[block({ state: "submitting" })]} onSubmit={vi.fn()} />);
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
