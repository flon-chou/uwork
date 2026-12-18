import { readFileSync } from "node:fs";
import type { ComponentType } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChecklistItem } from "../../../../../shared/chat-checklist";
import { ChecklistCapsule } from "../ChecklistCapsule";

const antdMock = vi.hoisted(() => ({ deferClose: false }));
// 可选延后 Popover 的关闭回调，用于验证 Esc 处理不依赖回调同任务到达
vi.mock("antd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("antd")>();
  const React = await import("react");
  const Popover = (props: Record<string, unknown>) => {
    const original = typeof props.onOpenChange === "function"
      ? (props.onOpenChange as (next: boolean) => void)
      : undefined;
    const onOpenChange = original === undefined
      ? undefined
      : (next: boolean) => {
          if (!next && antdMock.deferClose) {
            window.setTimeout(() => original(next), 0);
            return;
          }
          original(next);
        };
    return React.createElement(
      actual.Popover as unknown as ComponentType<Record<string, unknown>>,
      { ...props, onOpenChange },
    );
  };
  return { ...actual, Popover };
});

afterEach(() => {
  antdMock.deferClose = false;
  vi.restoreAllMocks();
});

const mixedItems: ChecklistItem[] = [
  { id: "t1", subject: "整理附件", state: "completed", blocks: ["t2"], blocked_by: [] },
  { id: "t2", subject: "生成目录", state: "in_progress", blocks: ["t3"], blocked_by: ["t1"] },
  { id: "t3", subject: "核对引用", state: "pending", blocks: [], blocked_by: ["t2"] },
];

function ruleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return match?.[1] ?? "";
}

describe("进度胶囊 ChecklistCapsule", () => {
  it("无清单不渲染空壳", () => {
    const { container } = render(<ChecklistCapsule items={[]} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole("button", { name: "查看执行清单" })).toBeNull();
    expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull();
  });

  it("胶囊按内容收缩：外层槽与输入区对齐，内部胶囊非等宽、pill 实底轻投影", () => {
    const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    const slot = ruleBlock(css, ".uw-checklist-slot");
    const capsule = ruleBlock(css, ".uw-checklist-capsule");
    expect(slot).toMatch(/width:\s*min\(860px,\s*100%\)/);
    expect(slot).toMatch(/justify-content:\s*center/);
    expect(capsule).toMatch(/display:\s*inline-flex/);
    expect(capsule).toMatch(/max-width:\s*min\(420px,\s*100%\)/);
    expect(capsule).not.toMatch(/\bwidth:\s*min\(860px/);
    expect(capsule).not.toMatch(/\bwidth:\s*100%/);
    expect(capsule).toMatch(/height:\s*32px/);
    expect(capsule).toMatch(/padding:\s*0 var\(--uw-space-3\)/);
    expect(capsule).toMatch(/border-radius:\s*var\(--uw-radius-pill\)/);
    expect(capsule).toMatch(/background:\s*var\(--uw-bg-container\)/);
    expect(capsule).toMatch(/border:\s*1px solid var\(--uw-border-subtle\)/);
    expect(capsule).toMatch(/box-shadow:\s*var\(--uw-shadow-sm\)/);
    expect(css).not.toContain(".uw-checklist-capsule.is-open");
    expect(css).not.toMatch(/\.uw-checklist-items\b/);
    const panelItems = ruleBlock(css, ".uw-checklist-panel-items");
    expect(panelItems).toMatch(/max-height:\s*320px/);
    expect(panelItems).toMatch(/overflow-y:\s*auto/);
    expect(panelItems).toMatch(/scrollbar-width:\s*none/);
    const panelSubject = ruleBlock(css, ".uw-checklist-panel-subject");
    expect(panelSubject).toMatch(/overflow-wrap:\s*anywhere/);
    expect(panelSubject).toMatch(/display:\s*-webkit-box/);
    expect(panelSubject).toMatch(/-webkit-line-clamp:\s*2/);
    expect(panelSubject).toMatch(/overflow:\s*hidden/);
    expect(css).toMatch(/\.uw-checklist-panel-item\[data-state="completed"\]\s+\.uw-checklist-panel-icon\s*\{[^}]*var\(--uw-status-success-icon\)/s);
    expect(css).toMatch(/\.uw-checklist-panel-item\[data-state="in_progress"\]\s+\.uw-checklist-panel-icon\s*\{[^}]*var\(--uw-status-info-icon\)/s);
    expect(css).toMatch(/\.uw-checklist-panel-item\[data-state="pending"\]\s+\.uw-checklist-panel-icon\s*\{[^}]*var\(--uw-text-tertiary\)/s);
    expect(css).toMatch(/\.uw-checklist-capsule\[data-state="completed"\]\s+\.uw-checklist-capsule-icon\s*\{[^}]*var\(--uw-status-success-icon\)/s);
    expect(css).toMatch(/\.uw-checklist-capsule\[data-state="in_progress"\]\s+\.uw-checklist-capsule-icon\s*\{[^}]*var\(--uw-status-info-icon\)/s);
    expect(css).toMatch(/\.uw-checklist-capsule\[data-state="pending"\]\s+\.uw-checklist-capsule-icon\s*\{[^}]*var\(--uw-text-tertiary\)/s);
    expect(css).not.toContain(".uw-checklist-panel-waiting");
  });

  it("主页面只渲染内容宽度胶囊：真实图标、数字分级与单行当前项；不渲染列表", () => {
    const { container } = render(<ChecklistCapsule items={mixedItems} />);
    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).not.toHaveAttribute("aria-haspopup");
    expect(trigger).not.toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).not.toHaveAttribute("aria-expanded");
    expect(trigger).not.toHaveClass("is-complete");
    expect(trigger).toHaveAttribute("data-state", "in_progress");
    expect(trigger.querySelector('[aria-label="loading"]')).not.toBeNull();
    expect(trigger.querySelector(".uw-step-chevron")).toBeNull();
    expect(trigger.querySelector(".uw-checklist-capsule-icon")).not.toBeNull();
    expect(trigger.querySelector(".uw-checklist-capsule-count")).toHaveTextContent("已完成 1/3");
    const current = trigger.querySelector<HTMLElement>(".uw-checklist-capsule-current");
    expect(current).not.toBeNull();
    expect(current).toHaveTextContent("生成目录");
    expect(current?.getAttribute("title")).toBe("生成目录");
    expect(container.querySelector(".uw-checklist-slot")).not.toBeNull();
    expect(container.querySelector(".uw-checklist-capsule")).toBe(trigger);
    expect(container.querySelector("ul")).toBeNull();
    expect(container.querySelector(".uw-checklist-panel-items")).toBeNull();
    expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull();
  });

  it("浮层保留具名 region 且无 tooltip 语义；焦点移走后 Esc 不抢焦点", async () => {
    const user = userEvent.setup();
    render(
      <>
        <ChecklistCapsule items={mixedItems} />
        <button type="button">外部区域</button>
      </>,
    );
    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    await user.click(trigger);
    const panel = await screen.findByRole("region", { name: "执行清单" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(trigger).not.toHaveAttribute("aria-describedby");
    await waitFor(() => expect(panel).toHaveFocus());

    const external = screen.getByRole("button", { name: "外部区域" });
    external.focus();
    await user.keyboard("{Escape}");
    expect(external).toHaveFocus();
    expect(screen.getByRole("region", { name: "执行清单" })).toBeInTheDocument();

    panel.focus();
    await user.keyboard("{Escape}");
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull(),
      { timeout: 2500 },
    );
    expect(trigger).toHaveFocus();
  });

  it("click/Enter/Space 打开独立浮层；Esc 关闭并回触发器焦点；外部点击关闭", async () => {
    const user = userEvent.setup();
    render(
      <>
        <ChecklistCapsule items={mixedItems} />
        <button type="button">外部区域</button>
      </>,
    );
    const trigger = screen.getByRole("button", { name: "查看执行清单" });

    await user.click(trigger);
    let panel = await screen.findByRole("region", { name: "执行清单" });
    expect(panel).toHaveAttribute("tabindex", "0");
    expect(within(panel).getByText("执行清单")).toBeInTheDocument();
    expect(within(panel).getByText("已完成 1/3")).toBeInTheDocument();
    await waitFor(() => expect(panel).toHaveFocus());

    await user.keyboard("{Escape}");
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull(),
      { timeout: 2500 },
    );
    expect(trigger).toHaveFocus();

    await user.keyboard("{Enter}");
    panel = await screen.findByRole("region", { name: "执行清单" });
    await waitFor(() => expect(panel).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull(),
      { timeout: 2500 },
    );
    expect(trigger).toHaveFocus();

    await user.keyboard(" ");
    panel = await screen.findByRole("region", { name: "执行清单" });
    await waitFor(() => expect(panel).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "外部区域" }));
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull(),
      { timeout: 2500 },
    );
  });

  it("浮层用状态图标而非重复状态文案，无等待计数文案，阻塞任务标题按需 Tooltip 可达", async () => {
    const user = userEvent.setup();
    render(<ChecklistCapsule items={mixedItems} />);
    await user.click(screen.getByRole("button", { name: "查看执行清单" }));
    const panel = await screen.findByRole("region", { name: "执行清单" });
    const rows = panel.querySelectorAll(".uw-checklist-panel-item");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.querySelector('[aria-label="check-circle"]')).not.toBeNull();
    expect(rows[1]?.querySelector('[aria-label="loading"]')).not.toBeNull();
    expect(rows[2]?.querySelector('[aria-label="clock-circle"]')).not.toBeNull();
    expect(within(panel).queryByText("待开始")).toBeNull();
    expect(within(panel).queryByText("进行中")).toBeNull();
    expect(within(panel).queryByText(/^已完成$/)).toBeNull();
    expect(rows[0]).toHaveTextContent("整理附件");
    expect(rows[1]).toHaveTextContent("生成目录");
    expect(rows[2]).toHaveTextContent("核对引用");
    expect(rows[0]?.querySelector(".uw-checklist-panel-icon")).toHaveAttribute("aria-hidden", "true");
    expect(within(panel).getByRole("listitem", { name: "已完成：整理附件" })).toBeInTheDocument();
    expect(within(panel).getByRole("listitem", { name: "进行中：生成目录" })).toBeInTheDocument();
    expect(within(panel).getByRole("listitem", { name: "待开始：核对引用" })).toBeInTheDocument();
    expect(within(panel).queryByText(/等待/)).toBeNull();
    expect(rows[1]?.textContent).not.toContain("等待");

    // t2 的阻塞项 t1 已完成：不伪称当前阻塞；t3 阻塞项 t2 进行中：标题可聚焦查看阻塞 subject。
    const unblocked = within(panel).getByText("生成目录");
    expect(unblocked).not.toHaveAttribute("tabindex");
    const blocked = within(panel).getByText("核对引用");
    expect(blocked).toHaveAttribute("tabindex", "0");
    expect(blocked).toHaveAttribute("title", "核对引用");
    blocked.focus();
    expect(await screen.findByText("等待：生成目录")).toBeInTheDocument();
  });

  it("胶囊头图标随真实进度切换：待开始时钟/进行中加载/已完成完成", () => {
    const item = (state: string): ChecklistItem => ({
      id: "p1", subject: "唯一任务", state, blocks: [], blocked_by: [],
    });
    const { rerender } = render(<ChecklistCapsule items={[item("pending")]} />);
    let trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).toHaveAttribute("data-state", "pending");
    expect(trigger.querySelector('[aria-label="clock-circle"]')).not.toBeNull();

    rerender(<ChecklistCapsule items={[item("in_progress")]} />);
    trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).toHaveAttribute("data-state", "in_progress");
    expect(trigger.querySelector('[aria-label="loading"]')).not.toBeNull();

    rerender(<ChecklistCapsule items={[item("completed")]} />);
    trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).toHaveAttribute("data-state", "completed");
    expect(trigger).toHaveClass("is-complete");
    expect(trigger.querySelector('[aria-label="check-circle"]')).not.toBeNull();
  });

  it("全完成显示完成图标与完成数、无当前项", async () => {
    const user = userEvent.setup();
    render(<ChecklistCapsule items={[
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "completed", blocks: [], blocked_by: [] },
    ]} />);
    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).toHaveClass("is-complete");
    expect(trigger).toHaveAttribute("data-state", "completed");
    expect(trigger.querySelector('[aria-label="check-circle"]')).not.toBeNull();
    expect(trigger.querySelector(".uw-checklist-capsule-current")).toBeNull();
    expect(trigger).toHaveTextContent("已完成 2/2");
    await user.click(trigger);
    const panel = await screen.findByRole("region", { name: "执行清单" });
    expect(panel.querySelectorAll(".uw-checklist-panel-item")).toHaveLength(2);
    expect(panel.querySelectorAll('[aria-label="check-circle"]')).toHaveLength(2);
  });

  it("长标题最多两行溢出省略且保留完整原文，未知阻塞 id 如实显示", async () => {
    const user = userEvent.setup();
    const longSubject = "核对全部附件材料口径与引用出处并逐项确认".repeat(8);
    render(<ChecklistCapsule items={[
      { id: "t1", subject: longSubject, state: "pending", blocks: [], blocked_by: ["ghost-task"] },
    ]} />);
    await user.click(screen.getByRole("button", { name: "查看执行清单" }));
    const panel = await screen.findByRole("region", { name: "执行清单" });
    const subject = within(panel).getByText(longSubject);
    expect(subject).toBeInTheDocument();
    expect(subject).toHaveAttribute("title", longSubject);
    expect(subject).toHaveAttribute("tabindex", "0");
    expect(within(panel).queryByText(/等待/)).toBeNull();
    subject.focus();
    expect(await screen.findByText("等待：ghost-task")).toBeInTheDocument();
  });

  it("焦点在别处按 Esc 时，AntD 延后回调 onOpenChange 也不关闭且不抢焦点", async () => {
    const user = userEvent.setup();
    antdMock.deferClose = true;
    render(
      <>
        <ChecklistCapsule items={mixedItems} />
        <button type="button">外部区域</button>
      </>,
    );
    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    await user.click(trigger);
    const panel = await screen.findByRole("region", { name: "执行清单" });
    await waitFor(() => expect(panel).toHaveFocus());
    const external = screen.getByRole("button", { name: "外部区域" });
    external.focus();
    await user.keyboard("{Escape}");
    // 延后回调到达：旧实现按 setTimeout(0) 清标记会被击穿
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(external).toHaveFocus();
    expect(screen.getByRole("region", { name: "执行清单" })).toBeInTheDocument();
    // 被拒绝的作用域外 Esc 不阻碍后续正常外部点击关闭
    await user.click(external);
    await waitFor(
      () => expect(screen.queryByRole("region", { name: "执行清单" })).toBeNull(),
      { timeout: 2500 },
    );
  });

  it("语义归一只监听浮层容器与触发器节点，不监听整个 document.body", async () => {
    const user = userEvent.setup();
    const observe = vi.spyOn(MutationObserver.prototype, "observe");
    render(<ChecklistCapsule items={mixedItems} />);
    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    observe.mockClear();
    await user.click(trigger);
    const panel = await screen.findByRole("region", { name: "执行清单" });
    const container = panel.closest(".uw-checklist-popover-container");
    expect(container).not.toBeNull();
    const semanticCalls = observe.mock.calls.filter(([, options]) => {
      const filter = (options as MutationObserverInit | undefined)?.attributeFilter;
      return Array.isArray(filter)
        && (filter.includes("role") || filter.includes("aria-describedby"));
    });
    const targets = semanticCalls.map(([target]) => target);
    expect(semanticCalls).toHaveLength(2);
    expect(targets).not.toContain(document.body);
    expect(targets).toContain(container);
    expect(targets).toContain(trigger);
  });

  it("实时更新在浮层内同步，不重建/撑开页面列表", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<ChecklistCapsule items={mixedItems} />);
    await user.click(screen.getByRole("button", { name: "查看执行清单" }));
    const panel = await screen.findByRole("region", { name: "执行清单" });
    expect(within(panel).getByText("生成目录")).toBeInTheDocument();

    rerender(<ChecklistCapsule items={[
      { id: "t1", subject: "整理附件", state: "completed", blocks: [], blocked_by: [] },
      { id: "t2", subject: "生成目录", state: "completed", blocks: [], blocked_by: ["t1"] },
      { id: "t3", subject: "核对引用", state: "in_progress", blocks: [], blocked_by: ["t2"] },
    ]} />);

    const trigger = screen.getByRole("button", { name: "查看执行清单" });
    expect(trigger).toHaveTextContent("已完成 2/3");
    expect(trigger.querySelector(".uw-checklist-capsule-current")).toHaveTextContent("核对引用");
    expect(within(panel).getByText("已完成 2/3")).toBeInTheDocument();
    const rows = panel.querySelectorAll(".uw-checklist-panel-item");
    expect(rows[1]).toHaveAttribute("data-state", "completed");
    expect(rows[2]).toHaveAttribute("data-state", "in_progress");
    expect(rows[2]).toHaveTextContent("核对引用");
    expect(container.querySelector("ul")).toBeNull();
  });
});
