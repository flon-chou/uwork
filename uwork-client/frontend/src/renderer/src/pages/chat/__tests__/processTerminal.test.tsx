/** 终态工具呈现与自动展开（W7c/W8；设计 §5.2/§5.3、client-ui §5）。 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatDisplayStore } from "../../../chatDisplayStore";
import { groupStatusOf, ProcessGroup } from "../blocks/ProcessBlocks";
import type { ChatRound, RoundStep } from "../UWorkChatProvider";
import type { RowBlock } from "../blocks/stepRows";

afterEach(() => {
  chatDisplayStore.setExpandRunningDetail(false);
});

let seq = 0;
const tool = (state: string, extra: Partial<RowBlock> = {}): RowBlock => ({
  type: "tool", id: `t${++seq}`, tool_call_id: `t${seq}`, title: "写入", summary: "写入文件", state, ...extra,
});

const roundOf = (blocks: RowBlock[]): ChatRound<RowBlock> => ({
  key: `chain_${blocks[0]?.id ?? "x"}`,
  steps: blocks.map((block): RoundStep<RowBlock> => ({ kind: block.type === "thinking" ? "thinking" : "tool", block })),
  executed: blocks.filter((block) => ["success", "error", "interrupted"].includes(block.state ?? "")).length,
  failed: blocks.filter((block) => ["error", "denied"].includes(block.state ?? "")).length,
  lastKind: "tool",
});

describe("终态工具呈现（W7c）", () => {
  it("轮已终态而工具无结果证据：静态「结果未确认」，零转圈、不伪造成功或中断", () => {
    render(<ProcessGroup round={roundOf([tool("running")])} status="已处理" open onToggle={() => {}} settled />);
    expect(screen.getByText("结果未确认")).toBeInTheDocument();
    expect(document.querySelector(".anticon-loading")).toBeNull();
    expect(document.querySelector(".uw-step-icon.is-running")).toBeNull();
    expect(screen.queryByText(/已中断|成功/)).toBeNull();
  });

  it("真实终态保真：success/error/denied/interrupted 各自呈现", () => {
    render(<ProcessGroup
      round={roundOf([tool("success"), tool("error"), tool("denied"), tool("interrupted")])}
      status="已处理" open onToggle={() => {}} settled
    />);
    const icons = [...document.querySelectorAll(".uw-step-icon")].map((node) => node.className);
    expect(icons[0]).toContain("is-success");
    expect(icons[1]).toContain("is-error");
    expect(icons[2]).toContain("is-error");
    expect(icons[3]).toContain("is-muted");
    expect(document.querySelector(".anticon-loading")).toBeNull();
  });

  it("denied 行内摘要透传拒绝原因并剥离系统提醒标签", () => {
    render(<ProcessGroup
      round={roundOf([tool("denied", {
        title: "写入",
        summary: "写入 · /tmp/a.txt",
        result_text: "<system-reminder>被策略拒绝：只读工作区</system-reminder>",
        result_summary: "工具被拒绝执行",
      })])}
      status="已处理" open onToggle={() => {}} settled
    />);
    expect(screen.getByText("被策略拒绝：只读工作区")).toBeInTheDocument();
  });

  it("进行中的工具行仍可显示执行状态（等待不是错误）", () => {
    render(<ProcessGroup round={roundOf([tool("running")])} status="处理中" open onToggle={() => {}} active />);
    expect(document.querySelector(".uw-step-icon.is-running")).not.toBeNull();
    expect(screen.queryByText("结果未确认")).toBeNull();
  });
});

describe("行区常驻左侧导引竖线", () => {
  const twoSteps = roundOf([
    tool("success", { title: "读取", result_text: "第一份" }),
    tool("success", { title: "写入", result_text: "第二份" }),
  ]);

  it("多行组展开后行区存在且不依赖展开态切换导引线标记", () => {
    const { rerender } = render(
      <ProcessGroup round={twoSteps} status="已处理" open onToggle={() => {}} settled />,
    );
    const rows = document.querySelector(".uw-step-rows");
    expect(rows).not.toBeNull();
    expect(rows?.hasAttribute("data-rail")).toBe(false);
    rerender(<ProcessGroup round={twoSteps} status="已处理" open={false} onToggle={() => {}} settled />);
    expect(document.querySelector(".uw-step-rows")).toBeNull();
  });

  it("单行组折叠与展开态行区一致（竖线常驻）", () => {
    render(
      <ProcessGroup round={roundOf([tool("success", { title: "读取", result_text: "详情" })])}
        status="已处理" open onToggle={() => {}} settled />,
    );
    expect(document.querySelector(".uw-step-rows")?.hasAttribute("data-rail")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /读取/ }));
    expect(document.querySelector(".uw-step-rows")?.hasAttribute("data-rail")).toBe(false);
    expect(screen.getByText("详情")).toBeInTheDocument();
  });
});

describe("等待不算运行也不算失败（W7c）", () => {
  it("等待用户决定时工具行静态呈现，不转执行圈、不标失败", () => {
    render(<ProcessGroup
      round={roundOf([tool("running")])}
      status="等待中" open onToggle={() => {}} active waiting
    />);
    expect(document.querySelector(".anticon-loading")).toBeNull();
    expect(document.querySelector(".uw-step-icon.is-running")).toBeNull();
    expect(document.querySelector(".uw-step-icon.is-error")).toBeNull();
    expect(screen.queryByText("结果未确认")).toBeNull(); // 等待不是「未确认」
  });

  it("等待态组头用等待词，不写「处理中」", () => {
    expect(groupStatusOf({
      busy: true, isTail: true, lifecycle: "awaiting_permission", lastKind: "tool", waiting: true,
    })).toBe("等待中");
    expect(groupStatusOf({
      busy: true, isTail: true, lifecycle: "running", lastKind: "tool",
    })).toBe("处理中");
  });
});

describe("当前步骤自动展开（W8；默认关闭，设置 chat.expand_running_detail 开启）", () => {
  beforeEach(() => {
    chatDisplayStore.setExpandRunningDetail(true);
  });

  it("默认不自动展开当前执行步骤详情（仅显示步骤头）", () => {
    chatDisplayStore.setExpandRunningDetail(false);
    render(<ProcessGroup
      round={roundOf([tool("running", { result_text: "进行中输出" })])}
      status="处理中" open onToggle={() => {}} active
    />);
    expect(screen.getByText("写入")).toBeInTheDocument();
    expect(document.querySelector(".uw-step-code")).toBeNull();
    act(() => { chatDisplayStore.setExpandRunningDetail(true); });
    expect(screen.getByText("进行中输出")).toBeInTheDocument();
  });

  it("当前工具步骤开始即自动展开当前行", () => {
    render(<ProcessGroup
      round={roundOf([tool("success", { result_text: "旧结果" }), tool("running", { result_text: "进行中输出" })])}
      status="处理中" open onToggle={() => {}} active
    />);
    expect(screen.getByText("进行中输出")).toBeInTheDocument();
    expect(screen.queryByText("旧结果")).toBeNull(); // 历史行保持收起
  });

  it("结果更新不抢用户显式收起", () => {
    // 同一 tool_call_id 的后续帧（真实流式更新），行身份不变
    const frame = (text: string): ChatRound<RowBlock> => roundOf([{
      type: "tool", id: "t-same", tool_call_id: "t-same", title: "写入", summary: "写入文件",
      state: "running", result_text: text,
    }]);
    const { rerender } = render(
      <ProcessGroup round={frame("第一帧")} status="处理中" open onToggle={() => {}} active />,
    );
    expect(screen.getByText("第一帧")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /写入/ }));
    expect(screen.queryByText("第一帧")).toBeNull(); // 用户显式收起
    rerender(<ProcessGroup round={frame("第二帧")} status="处理中" open onToggle={() => {}} active />);
    expect(screen.queryByText("第二帧")).toBeNull(); // 后续帧不反复打开
  });

  it("流式详情以行区为唯一滚动容器：增长贴底，上翻后停止跟随", () => {
    const frame = (resultText: string): ChatRound<RowBlock> => roundOf([{
      type: "tool", id: "t-stream", tool_call_id: "t-stream", title: "写入", summary: "写入文件",
      state: "running", result_text: resultText,
    }]);
    const { rerender } = render(
      <ProcessGroup round={frame("第一帧")} status="处理中" open onToggle={() => {}} active />,
    );
    const rows = document.querySelector<HTMLElement>(".uw-step-rows");
    expect(rows).not.toBeNull();
    Object.defineProperty(rows!, "scrollHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(rows!, "clientHeight", { configurable: true, get: () => 50 });
    rerender(<ProcessGroup round={frame("第一帧第二帧")} status="处理中" open onToggle={() => {}} active />);
    expect(rows!.scrollTop).toBe(100); // 增长贴底
    rows!.scrollTop = 10;
    fireEvent.scroll(rows!);
    rerender(<ProcessGroup round={frame("第一帧第二帧第三帧")} status="处理中" open onToggle={() => {}} active />);
    expect(rows!.scrollTop).toBe(10); // 上翻后不被后续增量拽回底部
  });

  it("摘要与行标签同名（团队缺名）时行内不重复展示", () => {
    render(<ProcessGroup
      round={roundOf([tool("success", { title: "组建团队", summary: "组建团队" })])}
      status="已处理" open onToggle={() => {}} settled />);
    expect(screen.getByText("组建团队")).toBeInTheDocument();
    expect(document.querySelector(".uw-step-summary")).toBeNull();
  });

  it("无详情的行不渲染为可展开控件", () => {
    render(<ProcessGroup
      round={roundOf([tool("running", { summary: "" })])}
      status="处理中" open onToggle={() => {}} active />);
    expect(screen.getByText("写入")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /写入/ })).toBeNull();
  });

  it("失败轮指向真实失败步骤：最后错误行自动展开", () => {
    render(<ProcessGroup
      round={roundOf([
        tool("error", { result_text: "早期已恢复的错误" }),
        tool("success", { result_text: "成功结果" }),
        tool("error", { result_text: "轮末失败步骤" }),
      ])}
      status="已处理" open onToggle={() => {}} settled failed
    />);
    expect(screen.getByText("轮末失败步骤")).toBeInTheDocument();
    expect(screen.queryByText("早期已恢复的错误")).toBeNull();
  });

  it("失败轮无错误行时指向未收尾步骤", () => {
    render(<ProcessGroup
      round={roundOf([tool("success", { result_text: "成功结果" }), tool("running", { result_text: "未收尾输出" })])}
      status="已处理" open onToggle={() => {}} settled failed
    />);
    expect(screen.getByText("未收尾输出")).toBeInTheDocument();
    expect(screen.queryByText("成功结果")).toBeNull();
  });

  it("历史组不因失败全部展开（无失败步骤的组保持既有收起策略）", () => {
    render(<ProcessGroup
      round={roundOf([tool("success", { result_text: "成功结果" })])}
      status="已处理" open onToggle={() => {}} settled failed
    />);
    expect(screen.queryByText("成功结果")).toBeNull();
  });
});

describe("组头状态词闭集", () => {
  it("组级不设失败状态词：稳定组＝已处理；中断轮末组＝已中断；仅中断的历史组＝已处理", () => {
    expect(groupStatusOf({
      busy: false, isTail: false, lifecycle: "completed", lastKind: "tool",
    })).toBe("已处理");
    expect(groupStatusOf({
      busy: false, isTail: true, lifecycle: "interrupted", lastKind: "tool",
    })).toBe("已中断");
    expect(groupStatusOf({
      busy: false, isTail: false, lifecycle: "interrupted", lastKind: "tool",
    })).toBe("已处理");
  });

  it("含失败步骤的组头仍显示「已处理」并保留失败计数与行内失败标记", () => {
    render(<ProcessGroup
      round={roundOf([tool("success"), tool("error", { result_text: "失败输出" })])}
      status="已处理" open onToggle={() => {}} settled failed />);
    const head = screen.getByRole("button", { name: /已处理/ });
    expect(head.getAttribute("data-status")).toBe("已处理");
    expect(head.textContent).toContain("已执行 2 · 失败 1");
    expect(document.querySelectorAll(".uw-step-icon.is-error").length).toBeGreaterThan(0);
  });
});

describe("思考行转圈口径同 stepRows（S5）", () => {
  const thinking = (state: string): RowBlock => ({
    type: "thinking", id: `th-${++seq}`, text: "想", stream_state: state,
  }) as RowBlock;

  it("轮已终态而思考块仍带 streaming：静态，零转圈", () => {
    render(<ProcessGroup round={roundOf([thinking("streaming")])} status="已处理" open onToggle={() => {}} settled />);
    expect(document.querySelector(".anticon-loading")).toBeNull();
  });

  it("本轮在等用户（waiting）：静态，零转圈", () => {
    render(<ProcessGroup round={roundOf([thinking("streaming")])} status="等待中" open onToggle={() => {}} waiting />);
    expect(document.querySelector(".anticon-loading")).toBeNull();
  });

  it("真正进行中才转圈", () => {
    render(<ProcessGroup round={roundOf([thinking("streaming")])} status="正在思考" open onToggle={() => {}} active />);
    expect(document.querySelector(".anticon-loading")).not.toBeNull();
  });

  it("思考行摘要取首行文案；流式详情仅设置开启时自动展开到代码块", () => {
    chatDisplayStore.setExpandRunningDetail(true);
    const streaming: RowBlock = { type: "thinking", id: "th-multi", text: "\n第一行思考\n第二行思考", stream_state: "streaming" } as RowBlock;
    const multiline = roundOf([streaming]);
    const { rerender } = render(<ProcessGroup
      round={multiline}
      status="正在思考" open onToggle={() => {}} active />);
    expect(document.querySelector(".uw-step-summary")?.textContent).toBe("第一行思考");
    expect(document.querySelector(".uw-step-code")?.textContent).toContain("第一行思考");
    expect(document.querySelector(".uw-thinking-body")).toBeNull();
    act(() => { chatDisplayStore.setExpandRunningDetail(false); });
    expect(document.querySelector(".uw-step-summary")?.textContent).toBe("第一行思考");
    expect(document.querySelector(".uw-step-code")).toBeNull();
    rerender(<ProcessGroup
      round={roundOf([thinking("done")])}
      status="已处理" open onToggle={() => {}} settled />);
    expect(document.querySelector(".uw-step-code")).toBeNull();
  });

  it("单行思考组同样渲染组头（已处理），行区随组开合", () => {
    const { rerender } = render(<ProcessGroup
      round={roundOf([thinking("done")])}
      status="已处理" open={false} onToggle={() => {}} settled />);
    expect(screen.getByRole("button", { name: /已处理/ })).toBeInTheDocument();
    expect(document.querySelector(".uw-step-rows")).toBeNull();
    rerender(<ProcessGroup
      round={roundOf([thinking("done")])}
      status="已处理" open onToggle={() => {}} settled />);
    expect(screen.getByText("深度思考")).toBeInTheDocument();
  });

  it("运行中步骤头带 data-running（光影扫过标记）", () => {
    render(<ProcessGroup
      round={roundOf([tool("running", { result_text: "输出" })])}
      status="处理中" open onToggle={() => {}} active />);
    expect(document.querySelector('.uw-step-item[data-kind="tool"][data-running]')).not.toBeNull();
  });
});
