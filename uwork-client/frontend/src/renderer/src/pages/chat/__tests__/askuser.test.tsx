/** AskUser 问答链（五轮反馈；2026-12-06 R9 一次一题）：卡面交互＋执行链回执行行＋链级头。

- AskUserCard：一次仅渲染当前一题（跨 ask 块扁平有序），卡头箭头＋「i/N」逐题导航、
  单选点选项自动前进、本题 footer 主按钮（非末题「下一题」/末题「提交回答」）；
  footer 次按钮「无偏好」＝整包空答退出；卡面无直接打断入口；
  选项按钮组（multi_select 勾选）＋Other 自由文本＋整包一次提交
  （官方协议原子校验，不逐问发送）＋submitting 防重；失败回退＝块保持 pending、
  卡恢复可交互（Chat.tsx revertSubmittedToPending 同形制）。
- HitlReceipt：已决回执（ask answered／permission allowed|rejected）＝链内原位一等行，
  不归组、可点击展开详情；挂起卡在发送框槽（Chat.tsx 承载），不进链。
- TurnHeader：不设头像与名称，状态行常显（忙态＝处理中/等待中无耗时、无折叠；
  终态＝dot＋状态词·耗时＋共享细箭头）。
*/

import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AskUserCard } from "../AskUserCard";
import type { AskBlock } from "../model";
import { HitlReceipt, ProcessGroup, TurnHeader } from "../blocks/ProcessBlocks";
import type { ChatRound, ToolBlock } from "../UWorkChatProvider";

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
  it("渲染 header chip＋题干＋选项按钮；卡面无直接打断入口；单选提交整包一次（onSubmit 恰一次、载荷含 selected）", async () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} />);
    expect(screen.queryByLabelText(/打断当前轮/)).toBeNull();
    expect(screen.getByText("方案")).toBeInTheDocument();
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t9", answers: [{ question: "选哪个方案？", selected: ["B"], other: null }] },
    ]);
  });

  it("Other 自由文本：未选选项时走 other 字段", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/其他/), { target: { value: "下个月初" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t9", answers: [{ question: "选哪个方案？", selected: [], other: "下个月初" }] },
    ]);
  });

  it("multi_select 勾选两选项；多问经「下一题」前进后整包一次提交", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask({
      questions: [
        { ...question, multi_select: true },
        { question: "何时上线？", header: "时间", context: null,
          options: [{ label: "本周", description: "本周内" }, { label: "下周", description: "下周内" }],
          multi_select: false },
      ],
    })]} submitting={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: /A/ }));
    fireEvent.click(screen.getByRole("button", { name: /B/ }));
    fireEvent.click(screen.getByRole("button", { name: "下一题" }));
    fireEvent.click(screen.getByRole("radio", { name: /本周/ }));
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
      <AskUserCard asks={[ask()]} submitting onSubmit={onSubmit} />,
    );
    expect(screen.getByRole("button", { name: "提交回答" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "无偏好" })).toBeDisabled();
    rerender(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} />);
    expect(screen.getByRole("button", { name: "提交回答" })).toBeEnabled();
  });
});

describe("AskUserCard 一次一题与逐题导航（R9）", () => {
  const nextQuestion = {
    question: "何时上线？", header: "时间", context: null,
    options: [{ label: "本周", description: "本周内" }, { label: "下周", description: "下周内" }],
    multi_select: false,
  };
  const twoQuestions = ask({ questions: [question, nextQuestion] });
  const multiFirst = ask({ questions: [{ ...question, multi_select: true }, nextQuestion] });

  it("两问卡初始仅第一问题干在场，卡头位置指示 1/2", () => {
    render(<AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={vi.fn()} />);
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    expect(screen.queryByText("何时上线？")).toBeNull();
    expect(screen.getByText("1/2")).toBeInTheDocument();
  });

  it("箭头逐题切换且草稿保留：右到第二问、左回第一问仍选中 A", () => {
    render(<AskUserCard asks={[multiFirst]} submitting={false} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /A/ }));
    fireEvent.click(screen.getByRole("button", { name: "下一问" }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    expect(screen.queryByText("选哪个方案？")).toBeNull();
    expect(screen.getByText("2/2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "上一问" }));
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /A/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("单选点选项＝选定并自动前进；末题停留不越界", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    expect(screen.queryByText("选哪个方案？")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /本周/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "提交回答" })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("多选勾两选项不自动前进；本题 footer「下一题」前进", () => {
    render(<AskUserCard asks={[multiFirst]} submitting={false} onSubmit={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /A/ }));
    fireEvent.click(screen.getByRole("button", { name: /B/ }));
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /A/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /B/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "提交回答" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下一题" }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
  });

  it("末题 footer＝「提交回答」；整包 onSubmit 恰一次含两问答案", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={onSubmit} />);
    expect(screen.queryByRole("button", { name: "提交回答" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    fireEvent.click(screen.getByRole("radio", { name: /本周/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      {
        tool_call_id: "t9",
        answers: [
          { question: "选哪个方案？", selected: ["B"], other: null },
          { question: "何时上线？", selected: ["本周"], other: null },
        ],
      },
    ]);
  });

  it("「无偏好」整包空答退出：任何进度下可点，两问均 selected=[]、other=null 恰一次提交", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "无偏好" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith([
      {
        tool_call_id: "t9",
        answers: [
          { question: "选哪个方案？", selected: [], other: null },
          { question: "何时上线？", selected: [], other: null },
        ],
      },
    ]);
  });

  it("LLM 推荐仅按原 label 后缀显示，保留原 label 提交且不默认选中", () => {
    const onSubmit = vi.fn();
    const recommended: AskBlock = ask({ questions: [{
      ...question,
      options: [
        { label: "A (Recommended)", description: "方案A" },
        { label: "B", description: "方案B" },
      ],
    }] });
    render(<AskUserCard asks={[recommended]} submitting={false} onSubmit={onSubmit} />);
    expect(screen.getByText("推荐")).toBeInTheDocument();
    expect(screen.queryByText("A (Recommended)")).toBeNull();
    expect(screen.getByRole("radio", { name: /A/ })).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("radio", { name: /A/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledWith([{
      tool_call_id: "t9",
      answers: [{ question: "选哪个方案？", selected: ["A (Recommended)"], other: null }],
    }]);
  });

  it("选中标记不只靠颜色：单选圆点/多选勾选 class 与 ARIA 同步；IME 组合回车不提交", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(
      <AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} />,
    );
    const option = screen.getByRole("radio", { name: /A/ });
    fireEvent.click(option);
    expect(option.querySelector(".uw-askuser-indicator.is-radio.is-on")).not.toBeNull();
    rerender(<AskUserCard asks={[ask({ questions: [{ ...question, multi_select: true }] })]}
      submitting={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: /B/ }));
    expect(document.querySelector(".uw-askuser-indicator.is-checkbox.is-on")).not.toBeNull();
    const other = screen.getByLabelText(/其他/);
    fireEvent.keyDown(other, { key: "Enter", isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("送达未确认不锁卡（2026-12-09 裁定）：选项与提交始终可用", () => {
    const onSubmit = vi.fn();
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={onSubmit} />);
    expect(screen.getByRole("radio", { name: /A/ })).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "提交回答" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "核对" })).toBeNull();
  });

  it("按钮选中样式使用真实 token 且带可见控件标记", () => {
    const css = readFileSync(`${process.cwd()}/src/renderer/src/components/chat-composer.css`, "utf8");
    expect(css).not.toContain("var(--uw-border)");
    expect(css).not.toContain("var(--uw-primary)");
    expect(css).not.toContain("var(--uw-fill-secondary)");
    expect(css).toContain("var(--uw-border-default)");
    expect(css).toContain("var(--uw-selected-bg)");
    expect(css).toContain(".uw-askuser-indicator");
    expect(css).toContain("box-shadow: 0 0 0 2px var(--uw-action-ring)");
  });

  it("边界箭头禁用：首题左禁、末题右禁", () => {
    render(<AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "上一问" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下一问" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "下一问" }));
    expect(screen.getByRole("button", { name: "上一问" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "下一问" })).toBeDisabled();
  });

  it("跨 ask 块扁平有序：导航跨块、整包含两个 tool_call_id", () => {
    const onSubmit = vi.fn();
    const secondAsk: AskBlock = ask({
      id: "t10", tool_call_id: "t10",
      questions: [{ question: "何时上线？", header: "时间", context: null,
        options: [{ label: "本周", description: "本周内" }], multi_select: false }],
    });
    render(<AskUserCard asks={[ask(), secondAsk]} submitting={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /本周/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));
    expect(onSubmit).toHaveBeenCalledWith([
      { tool_call_id: "t9", answers: [{ question: "选哪个方案？", selected: ["B"], other: null }] },
      { tool_call_id: "t10", answers: [{ question: "何时上线？", selected: ["本周"], other: null }] },
    ]);
  });

  it("单选暴露 radiogroup/radio 语义与 roving tabindex；多选保持勾选组", () => {
    const { rerender } = render(
      <AskUserCard asks={[ask({ questions: [question, nextQuestion] })]} submitting={false} onSubmit={vi.fn()} />,
    );
    expect(screen.getByRole("radiogroup", { name: "选哪个方案？" })).toBeInTheDocument();
    const radioA = screen.getByRole("radio", { name: /A/ });
    const radioB = screen.getByRole("radio", { name: /B/ });
    expect(radioA).toHaveAttribute("aria-checked", "false");
    expect(radioA).toHaveAttribute("tabindex", "0");
    expect(radioB).toHaveAttribute("tabindex", "-1");
    expect(screen.queryByRole("button", { name: /A/ })).toBeNull();
    rerender(<AskUserCard asks={[multiFirst]} submitting={false} onSubmit={vi.fn()} />);
    expect(screen.getByRole("group", { name: "选哪个方案？" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /A/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("方向键在选项间移动并让选中跟随；Space 确认后自动前进，末题不自动提交", async () => {
    const onSubmit = vi.fn();
    render(
      <AskUserCard asks={[ask({ questions: [question, nextQuestion] })]} submitting={false} onSubmit={onSubmit} />,
    );
    const radioA = screen.getByRole("radio", { name: /A/ });
    radioA.focus();
    fireEvent.keyDown(radioA, { key: "ArrowDown" });
    const radioB = screen.getByRole("radio", { name: /B/ });
    expect(radioB).toHaveFocus();
    expect(radioB).toHaveAttribute("aria-checked", "true");
    expect(radioA).toHaveAttribute("tabindex", "-1");
    expect(radioB).toHaveAttribute("tabindex", "0");
    // 方向键只移动选中，不提前跳题
    expect(screen.getByText("选哪个方案？")).toBeInTheDocument();
    await userEvent.keyboard(" ");
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    expect(screen.getByText("2/2")).toBeInTheDocument();
    // 末题单选：选择停留、不自动提交
    fireEvent.click(screen.getByRole("radio", { name: /本周/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /本周/ })).toHaveAttribute("aria-checked", "true");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("方向键在选项间前后移动并回绕（聚焦跟随）", () => {
    render(<AskUserCard asks={[ask()]} submitting={false} onSubmit={vi.fn()} />);
    const radioA = screen.getByRole("radio", { name: /A/ });
    fireEvent.keyDown(radioA, { key: "ArrowUp" });
    const radioB = screen.getByRole("radio", { name: /B/ });
    expect(radioB).toHaveFocus();
    expect(radioB).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(radioB, { key: "ArrowRight" });
    expect(radioA).toHaveFocus();
    expect(radioA).toHaveAttribute("aria-checked", "true");
  });

  it("收到新一组 ask 时复位到首题，同组切题保留草稿", () => {
    const { rerender } = render(
      <AskUserCard asks={[twoQuestions]} submitting={false} onSubmit={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("radio", { name: /B/ }));
    expect(screen.getByText("何时上线？")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/其他/), { target: { value: "本周末" } });
    fireEvent.click(screen.getByRole("button", { name: "上一问" }));
    expect(screen.getByRole("radio", { name: /B/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("button", { name: "下一问" }));
    expect(screen.getByLabelText(/其他/)).toHaveValue("本周末");
    const nextAsk = ask({
      id: "t10",
      tool_call_id: "t10",
      questions: [
        { question: "新问题一？", header: "新一", context: null, options: [{ label: "甲", description: "" }], multi_select: false },
        { question: "新问题二？", header: "新二", context: null, options: [{ label: "乙", description: "" }], multi_select: false },
      ],
    });
    rerender(<AskUserCard asks={[nextAsk]} submitting={false} onSubmit={vi.fn()} />);
    expect(screen.getByText("新问题一？")).toBeInTheDocument();
    expect(screen.getByText("1/2")).toBeInTheDocument();
  });
});

describe("执行链回执行行与链级头（五轮反馈；七轮分段）", () => {
  const roundOf = (steps: ChatRound["steps"]): ChatRound => ({
    key: "chain_1", steps, executed: 0, failed: 0, lastKind: "tool",
  });
  const headerOf = (workedMs: number, running: boolean) => (
    <TurnHeader lifecycle={running ? "running" : "completed"} running={running} hasProcess
      open={false} onToggle={() => {}} workedMs={workedMs} />
  );

  it("已决回执＝链内原位一等行（问答已回答／权限已允许），不归组、可展开问题与回答", () => {
    const { rerender } = render(<HitlReceipt kind="ask" block={ask({
      state: "answered",
      answers: [{ question: "选哪个方案？", selected: ["B"], other: null }],
    })} />);
    expect(screen.getByText("问答")).toBeInTheDocument();
    expect(screen.getByText(/方案 · 已回答/)).toBeInTheDocument();
    const row = screen.getByRole("button", { name: /问答.*方案 · 已回答/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".uw-step-code")).toBeNull();
    fireEvent.click(row);
    const detail = document.querySelector(".uw-ask-receipt")?.textContent ?? "";
    expect(detail).toContain("选哪个方案？");
    expect(detail).toContain("B");
    expect(document.querySelector(".uw-step-code")).toBeNull();

    rerender(<HitlReceipt kind="permission" block={{
      type: "permission", id: "p1", tool_call_id: "t1", permission_request_id: "pr1",
      title: "执行命令", summary: "执行命令（已脱敏）", risk: "低", scope: "本次",
      request_digest: "d", state: "allowed",
    }} />);
    expect(screen.getByText("权限确认")).toBeInTheDocument();
    expect(screen.getByText(/已允许/)).toBeInTheDocument();
  });

  it("问答回执如实呈现空答、多选与自由文本，缺答案元数据不冒充空答", () => {
    const open = (answers: AskBlock["answers"]): string => {
      const { unmount } = render(<HitlReceipt kind="ask" block={ask({ state: "answered", answers })} />);
      fireEvent.click(screen.getByRole("button", { name: /问答/ }));
      const text = document.querySelector(".uw-ask-receipt")?.textContent ?? "";
      unmount();
      return text;
    };
    expect(open([{ question: "选哪个方案？", selected: [], other: null }])).toContain("未作选择");
    expect(open([{ question: "选哪个方案？", selected: [], other: "下个月初" }])).toContain("其他：下个月初");
    expect(open([{ question: "选哪个方案？", selected: ["A", "B"], other: null }])).toContain("A、B");
    expect(open(undefined)).not.toContain("未作选择");
  });

  it("问答结果保真：error/denied/interrupted 不显示已回答", () => {
    for (const [state, text] of [
      ["error", "已失败"], ["denied", "已拒绝"], ["interrupted", "已中断"],
    ] as const) {
      const { unmount } = render(
        <HitlReceipt kind="ask" block={ask({ state })} />,
      );
      expect(screen.getByText(new RegExp(text))).toBeInTheDocument();
      expect(screen.queryByText(/已回答/)).toBeNull();
      unmount();
    }
  });

  it("过程组：组头＝状态词＋计数副串；单行组无组头平铺", () => {
    const toolBlock = (id: string, title: string, state = "success"): ToolBlock => ({
      type: "tool", id, tool_call_id: id, title, summary: `${title} · /tmp/a.txt`, state,
      result_summary: "完成",
    });
    const { rerender } = render(
      <ProcessGroup round={roundOf([{ kind: "tool", block: toolBlock("t1", "读取") }])}
        status="已处理" open onToggle={() => {}} />,
    );
    // 单行组无组头：行直接平铺
    expect(screen.queryByRole("button", { name: /已处理/ })).toBeNull();
    expect(screen.getByText("读取")).toBeInTheDocument();

    rerender(
      <ProcessGroup round={{
        key: "chain_2", executed: 2, failed: 1, lastKind: "tool",
        steps: [
          { kind: "tool", block: toolBlock("t1", "读取") },
          { kind: "tool", block: toolBlock("t2", "写入", "error") },
        ],
      }} status="已处理" open onToggle={() => {}} />,
    );
    expect(screen.getByRole("button", { name: /已处理/ })).toBeInTheDocument();
    expect(screen.getByText(/已执行 2/)).toBeInTheDocument();
    expect(screen.getByText(/失败 1/)).toBeInTheDocument();
  });

  it("回合头不渲染头像与名称：忙态处理中（无折叠）、终态状态行", () => {
    const { container, rerender } = render(headerOf(125_000, true));
    expect(screen.queryByText("UWork")).toBeNull();
    expect(container.querySelector(".uw-chat-turn-avatar")).toBeNull();
    expect(container.querySelector(".uw-chat-turn-id")).toBeNull();
    expect(screen.getByText("处理中")).toBeInTheDocument();
    expect(screen.queryByText(/耗时/)).toBeNull();
    // 忙态链体恒展开，不出折叠按钮
    expect(container.querySelector("button.uw-chat-turn-status")).toBeNull();
    rerender(headerOf(125_000, false));
    expect(screen.getByText(/已完成 · 耗时 2分5秒/)).toBeInTheDocument();
    expect(container.querySelector("button.uw-chat-turn-status")).not.toBeNull();
  });

  it("回合头等待用户生命周期：等待中静态头、无折叠无耗时", () => {
    const { container } = render(
      <TurnHeader lifecycle="awaiting_permission" running hasProcess open={false} onToggle={() => {}} />,
    );
    const head = container.querySelector(".uw-chat-turn-head");
    expect(head?.textContent).toContain("等待中");
    expect(head?.textContent).not.toContain("耗时");
    expect(head?.querySelector("button")).toBeNull();
  });

  it("链级头终态耗时：秒级「N秒」/「M分S秒」；忙态显示处理中且不显示耗时", () => {
    const { rerender } = render(headerOf(125_000, false));
    expect(screen.getByText(/耗时 2分5秒/)).toBeInTheDocument();

    rerender(headerOf(42_000, false));
    expect(screen.getByText(/耗时 42秒/)).toBeInTheDocument();

    rerender(headerOf(0, true));
    expect(screen.queryByText(/耗时/)).toBeNull();
    expect(screen.getByText("处理中")).toBeInTheDocument();
  });

  it("忙态不调度任何计时器（运行中不显示计时）", () => {
    const setInterval = vi.spyOn(window, "setInterval");
    try {
      render(headerOf(0, true));
      expect(setInterval).not.toHaveBeenCalled();
    } finally {
      setInterval.mockRestore();
    }
  });
});
