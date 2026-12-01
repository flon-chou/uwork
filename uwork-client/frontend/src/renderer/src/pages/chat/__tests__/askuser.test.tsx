/** AskUser 问答链（五轮反馈）：卡面交互＋执行链问答行＋组头净执行时长。

- AskUserCard：选项按钮组（multi_select 勾选）＋Other 自由文本＋整包一次提交
  （官方协议原子校验，不逐问发送）＋submitting 防重；失败回退＝块保持 pending、
  卡恢复可交互（Chat.tsx revertSubmittedToPending 同形制）。
- StepGroup：ask 行「问答 · 首问 header · 等待回答/已回答」（已答凭 tool_result
  证据收口）；组头「· 已工作 N 分钟」净执行口径（<60s＝不足 1 分钟，≥60s 向下
  取整；运行中本地 1s tick＝基线＋当前段，终态定格）。
*/

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AskUserCard } from "../AskUserCard";
import type { AskBlock } from "../model";
import { StepGroup } from "../blocks/StepGroup";
import type { ChatRound } from "../UWorkChatProvider";

const question = {
  question: "选哪个方案？", header: "方案", context: null,
  options: [
    { label: "A", description: "方案A" },
    { label: "B", description: "方案B" },
  ],
  multi_select: false,
};

const ask = (overrides: Partial<AskBlock> = {}): AskBlock => ({
  type: "ask", id: "t9", tool_call_id: "t9", state: "pending",
  questions: [question],
  ...overrides,
});

describe("AskUserCard", () => {
  it("渲染 header chip＋题干＋选项按钮；单选提交整包一次（onSubmit 恰一次、载荷含 selected）", async () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} onInterrupt={vi.fn()} />);
    expect(screen.getByText("方案")).toBeInTheDocument();
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t9", answers: [{ question: "选哪个方案？", selected: ["B"], other: null }] },
    ]);
  });

  it("Other 自由文本：未选选项时走 other 字段", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} onInterrupt={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/其他/), { target: { value: "下个月初" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t9", answers: [{ question: "选哪个方案？", selected: [], other: "下个月初" }] },
    ]);
  });

  it("multi_select 勾选两选项；多问整包一次提交", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask({
      questions: [
        { ...question, multi_select: true },
        { question: "何时上线？", header: "时间", context: null,
          options: [{ label: "本周", description: "本周内" }, { label: "下周", description: "下周内" }],
          multi_select: false },
      ],
    })]} submitting={false} onSubmit={onSubmit} onInterrupt={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /A/ }));
    fireEvent.click(screen.getByRole("button", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: /本周/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      {
        tool_call_id: "t9",
        answers: [
          { question: "选哪个方案？", selected: ["A", "B"], other: null },
          { question: "何时上线？", selected: ["本周"], other: null },
        ],
      },
    ]);
  });

  it("submitting 防重：提交按钮禁用、选项禁交互；失败回退（submitting=false）恢复可交互", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <AskUserCard asks={[ask()]} submitting onSubmit={onSubmit} onInterrupt={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "提交回答" })).toBeDisabled();
    rerender(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} onInterrupt={vi.fn()} />);
    expect(screen.getByRole("button", { name: "提交回答" })).toBeEnabled();
  });
});

describe("执行链问答行与组头计时（五轮反馈）", () => {
  const roundOf = (steps: ChatRound["steps"]): ChatRound => ({
    key: "chain_1", steps, toolCount: 0, failedToolCount: 0,
  });

  it("ask 行：pending＝等待回答；answered＝已回答（凭 tool_result 证据）", () => {
    const { rerender } = render(
      <StepGroup round={roundOf([{ kind: "ask", block: ask() }])} running={false} />,
    );
    // 终态组默认折叠：先展开再断言行内容；行＝标签「问答」＋摘要「首问 header · 等待回答」
    fireEvent.click(screen.getByRole("button", { name: /问答/ }));
    expect(screen.getAllByText("问答").length).toBeGreaterThan(0); // 组头＋行标签
    expect(screen.getByText(/方案 · 等待回答/)).toBeInTheDocument();

    rerender(<StepGroup
      round={roundOf([{ kind: "ask", block: ask({ state: "answered" }) }])}
      running={false}
    />);
    expect(screen.getByText(/方案 · 已回答/)).toBeInTheDocument();
  });

  it("组头净执行时长：≥60s 向下取整分钟；不足 1 分钟文案；终态定格", () => {
    const { rerender } = render(
      <StepGroup
        round={roundOf([{ kind: "tool", block: { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取 a.txt", state: "success" } }])}
        running={false}
        workedMs={125_000}
        segmentStartedAt={null}
      />,
    );
    expect(screen.getByText(/已工作 2 分钟/)).toBeInTheDocument();

    rerender(<StepGroup
      round={roundOf([{ kind: "tool", block: { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取 a.txt", state: "success" } }])}
      running={false}
      workedMs={0}
      segmentStartedAt={null}
    />);
    expect(screen.getByText(/已工作不足 1 分钟/)).toBeInTheDocument();
  });

  it("运行中本地 tick＝基线＋当前段已耗（segment_started_at 61s+ 段计入分钟）", () => {
    const started = new Date(Date.now() - 125_000).toISOString();
    render(
      <StepGroup
        round={roundOf([{ kind: "tool", block: { type: "tool", id: "t1", tool_call_id: "t1", title: "读取", summary: "读取 a.txt", state: "running" } }])}
        running
        workedMs={0}
        segmentStartedAt={started}
      />,
    );
    expect(screen.getByText(/已工作 2 分钟/)).toBeInTheDocument();
  });
});
