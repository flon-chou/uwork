/** 问答回执（阶段 A2）：题干匹配答案、dl/dt/dd 卡片、空答与缺答案保真、共享行语义。 */
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HitlReceipt } from "../blocks/ProcessBlocks";
import { askReceiptOf } from "../blocks/stepRows";
import type { RowBlock } from "../blocks/stepRows";

const askBlock = (overrides: Partial<RowBlock> = {}): RowBlock => ({
  type: "ask",
  tool_call_id: "call-1",
  state: "answered",
  questions: [
    { question: "素材来源？", header: "素材来源" },
    { question: "交付方式？", header: "交付方式" },
  ],
  answers: [
    { question: "素材来源？", selected: ["本地上传（推荐）"], other: null },
    { question: "交付方式？", selected: [], other: "先给草稿" },
  ],
  ...overrides,
});

describe("askReceiptOf（按题干匹配，不按序号兜底）", () => {
  it("多问顺序不同仍按题干配对；保留（推荐）原标签，自填另行", () => {
    expect(askReceiptOf(askBlock({
      questions: [
        { question: "交付方式？", header: "交付方式" },
        { question: "素材来源？", header: "素材来源" },
      ],
      answers: [
        { question: "素材来源？", selected: ["本地上传（推荐）"], other: null },
        { question: "交付方式？", selected: [], other: "先给草稿" },
      ],
    }))).toEqual([
      { question: "交付方式？", answers: ["其他：先给草稿"] },
      { question: "素材来源？", answers: ["本地上传（推荐）"] },
    ]);
  });

  it("多选清楚分隔、自填另起一行；真实空答显示未作选择", () => {
    expect(askReceiptOf(askBlock({
      questions: [
        { question: "范围？", header: "范围" },
        { question: "偏好？", header: "偏好" },
      ],
      answers: [
        { question: "范围？", selected: ["A（推荐）", "B"], other: "补充说明" },
        { question: "偏好？", selected: [], other: null },
      ],
    }))).toEqual([
      { question: "范围？", answers: ["A（推荐）、B", "其他：补充说明"] },
      { question: "偏好？", answers: ["未作选择"] },
    ]);
  });

  it("缺答案记录或整体无 answers 元数据：如实缺答案，不冒充空答", () => {
    expect(askReceiptOf(askBlock({
      questions: [
        { question: "素材来源？", header: "素材来源" },
        { question: "交付方式？", header: "交付方式" },
      ],
      answers: [{ question: "交付方式？", selected: ["先给草稿"], other: null }],
    }))).toEqual([
      { question: "素材来源？", answers: [] },
      { question: "交付方式？", answers: ["先给草稿"] },
    ]);
    expect(askReceiptOf(askBlock({ answers: undefined }))).toEqual([
      { question: "素材来源？", answers: [] },
      { question: "交付方式？", answers: [] },
    ]);
  });

  it("题干缺失时以 header 兜底显示，且不拿 header 去匹配答案", () => {
    expect(askReceiptOf(askBlock({
      questions: [{ question: "", header: "素材来源" }],
      answers: [{ question: "素材来源", selected: ["X"], other: null }],
    }))).toEqual([{ question: "素材来源", answers: [] }]);
  });
});

describe("HitlReceipt 问答卡片（单卡、语义结构、共享 StepRow 语义）", () => {
  it("展开为单张描边卡片，以 dl/dt/dd 呈现问题与答案，可再次收起", () => {
    render(<HitlReceipt kind="ask" block={askBlock()} />);
    const row = screen.getByRole("button", { name: /问答.*素材来源 · 已回答/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".uw-ask-receipt")).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    const cards = document.querySelectorAll("dl.uw-ask-receipt");
    expect(cards).toHaveLength(1);
    expect([...cards[0].querySelectorAll("dt")].map((node) => node.textContent)).toEqual([
      "素材来源？", "交付方式？",
    ]);
    expect([...cards[0].querySelectorAll("dd")].map((node) => node.textContent)).toEqual([
      "本地上传（推荐）", "其他：先给草稿",
    ]);
    expect(document.querySelector(".uw-step-code")).toBeNull();
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector(".uw-ask-receipt")).toBeNull();
  });

  it("多问同卡：多选自填分行、空答未作选择、缺答案不产物答案行", () => {
    render(<HitlReceipt kind="ask" block={askBlock({
      questions: [
        { question: "范围？", header: "范围" },
        { question: "偏好？", header: "偏好" },
        { question: "缺少答案？", header: "缺少" },
        { question: "交付方式？", header: "交付方式" },
      ],
      answers: [
        { question: "范围？", selected: ["A（推荐）", "B"], other: "补充说明" },
        { question: "偏好？", selected: [], other: null },
        { question: "交付方式？", selected: [], other: "先给草稿" },
      ],
    })} />);
    fireEvent.click(screen.getByRole("button", { name: /问答/ }));
    const card = document.querySelector(".uw-ask-receipt");
    expect(card).not.toBeNull();
    const items = [...(card?.querySelectorAll(".uw-ask-receipt-item") ?? [])];
    expect(items).toHaveLength(4);
    expect([...items[0].querySelectorAll(".uw-ask-receipt-answer-line")].map((node) => node.textContent))
      .toEqual(["A（推荐）、B", "其他：补充说明"]);
    expect(items[1].querySelector("dd")?.textContent).toBe("未作选择");
    expect(items[2].querySelector("dt")?.textContent).toBe("缺少答案？");
    expect(items[2].querySelector("dd")).toBeNull();
    expect(items[3].querySelector("dd")?.textContent).toBe("其他：先给草稿");
  });

  it("无问题（空详情）不造可展开按钮，保持共享 StepRow 静态语义", () => {
    render(<HitlReceipt kind="ask" block={askBlock({ questions: [], answers: [] })} />);
    expect(screen.queryByRole("button")).toBeNull();
    const row = document.querySelector(".uw-step-row.is-static");
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain("问答");
    expect(document.querySelector(".uw-ask-receipt")).toBeNull();
  });

  it("权限回执仍为脱敏摘要详情，不渲染问答卡片", () => {
    render(<HitlReceipt kind="permission" block={{
      type: "permission", id: "p1", tool_call_id: "t1", permission_request_id: "pr1",
      title: "执行命令", summary: "执行命令（已脱敏）", state: "allowed",
    }} />);
    const row = screen.getByRole("button", { name: /权限确认.*已允许/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(row);
    expect(document.querySelector(".uw-ask-receipt")).toBeNull();
    expect(document.querySelector(".uw-step-detail")?.textContent).toContain("执行命令（已脱敏）");
  });

  it("长问题与长答案完整渲染；卡片限高 320 内滚、隐藏滚动条、语义 token 随明暗主题", () => {
    const longQuestion = `长问题：${"需要逐项核验材料口径与附件清单。".repeat(30)}`;
    const longAnswer = `长答案：${"已确认保留全部未结项报告并逐条核对。".repeat(30)}`;
    render(<HitlReceipt kind="ask" block={askBlock({
      questions: [{ question: longQuestion, header: "长问题" }],
      answers: [{ question: longQuestion, selected: [longAnswer], other: null }],
    })} />);
    fireEvent.click(screen.getByRole("button", { name: /问答/ }));
    expect(document.querySelector(".uw-ask-receipt-question")?.textContent).toBe(longQuestion);
    expect(document.querySelector(".uw-ask-receipt-answer")?.textContent).toBe(longAnswer);

    const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*max-height:\s*320px/s);
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*overflow-y:\s*auto/s);
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*scrollbar-width:\s*none/s);
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*border:\s*1px solid var\(--uw-border-(subtle|default)\)/s);
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*border-radius:\s*var\(--uw-radius-md\)/s);
    expect(css).toMatch(/\.uw-ask-receipt\s*\{[^}]*background:\s*var\(--uw-bg-container\)/s);
    expect(css).toMatch(/\.uw-ask-receipt-question\s*\{[^}]*color:\s*var\(--uw-text-primary\)/s);
    expect(css).toMatch(/\.uw-ask-receipt-answer\s*\{[^}]*color:\s*var\(--uw-text-secondary\)/s);
    expect(css).toMatch(/\.uw-ask-receipt-question\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  });
});
