/** 助手 footer 复制显隐与间距（阶段 A1）：渲染可见性与 chat.css 契约。 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AssistantFooter, UserMessageActions } from "../blocks/Blocks";
import type { ChatItem } from "../model";

const css = readFileSync(`${process.cwd()}/src/renderer/src/pages/chat.css`, "utf8");

function attachStyles(): () => void {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  return () => style.remove();
}

function effectiveOpacity(element: Element): number {
  let value = 1;
  let node: Element | null = element;
  while (node !== null && node instanceof HTMLElement) {
    const opacity = getComputedStyle(node).opacity;
    if (opacity !== "") value *= Number(opacity);
    node = node.parentElement;
  }
  return value;
}

const assistantItem: ChatItem = {
  key: "reply:r-1",
  role: "assistant",
  message_id: "r-1",
  reply_id: "r-1",
  lifecycle: "completed",
  terminal: { finished_reason: "completed" },
  blocks: [{ type: "text", id: "b1", markdown: "已完成", stream_state: "done" }],
  transport: "connected",
};

const userItem: ChatItem = {
  key: "user:u-1",
  role: "user",
  message_id: "u-1",
  lifecycle: "completed",
  blocks: [{ type: "text", id: "ub", markdown: "用户问题", stream_state: "done" }],
  transport: "connected",
};

describe("助手 footer 复制显隐与间距（阶段 A1）", () => {
  it("助手复制按钮渲染即常显：悬停前与键盘聚焦后均可见", async () => {
    const detach = attachStyles();
    try {
      render(createElement(AssistantFooter, {
        item: assistantItem,
        extras: { lifecycle: "completed", terminalAt: "2026-12-08T02:03:04+00:00" },
      }));
      const copy = screen.getByRole("button", { name: "复制回复" });
      expect(copy).toBeVisible();
      expect(effectiveOpacity(copy)).not.toBe(0);
      await userEvent.tab();
      expect(copy).toHaveFocus();
      expect(copy).toBeVisible();
      expect(effectiveOpacity(copy)).not.toBe(0);
    } finally {
      detach();
    }
  });

  it("用户消息复制在键盘聚焦后可见（悬停/焦点显现）", async () => {
    const detach = attachStyles();
    try {
      render(createElement(
        "div",
        { className: "uw-chat-user-bubble" },
        createElement(UserMessageActions, { item: userItem, time: "2026-12-08 10:00" }),
      ));
      const actions = document.querySelector<HTMLElement>(".uw-chat-user-actions");
      expect(actions).not.toBeNull();
      expect(effectiveOpacity(actions!)).toBe(0);
      await userEvent.tab();
      const copy = screen.getByRole("button", { name: "复制" });
      expect(copy).toHaveFocus();
      expect(effectiveOpacity(actions!)).toBe(1);
      expect(copy).toBeVisible();
    } finally {
      detach();
    }
  });

  it("用户气泡操作仍为 hover/焦点显现", () => {
    expect(css).toMatch(/\.uw-chat-user-actions\s*\{[^}]*opacity:\s*0/s);
    expect(css).toMatch(/\.uw-chat-user-bubble:hover\s+\.uw-chat-user-actions/s);
    expect(css).toMatch(/\.uw-chat-user-bubble:focus-within\s+\.uw-chat-user-actions/s);
  });

  it("footer 与正文间距 8px token，且清掉 Bubble footer 槽默认 margin", () => {
    expect(css).toMatch(/\.uw-chat-assistant-footer\s*\{[^}]*margin-top:\s*var\(--uw-space-2\)/s);
    expect(css).toMatch(/\.uw-chat-assistant-bubble\s+\.ant-bubble-footer\s*\{[^}]*margin-block-start:\s*0/s);
  });
});


describe("运行态 footer 行内活动指示（D4）", () => {
  it("活动指示位于 footer 行（复制同位）且无独立行容器样式", () => {
    expect(css).toMatch(/\.uw-chat-footer-row\s*\{[^}]*display:\s*flex/s);
    expect(css).toMatch(/\.uw-chat-activity\s*\{[^}]*color:\s*var\(--uw-text-secondary\)/s);
    expect(css).not.toMatch(/\.uw-chat-assistant-footer\s*>\s*\.uw-chat-activity\s*\{/s);
  });
});

describe("运行中步骤头光影（2026-12-26）", () => {
  it("data-running 行头文字挂循环扫光，reduced-motion 关闭", () => {
    expect(css).toMatch(/\.uw-step-item\[data-running\]\s+\.uw-step-label[^{]*\{[^}]*animation:\s*uw-step-head-shimmer/s);
    expect(css).toMatch(/@keyframes uw-step-head-shimmer\s*\{/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.uw-step-item\[data-running\]\s+\.uw-step-label/s);
  });
});
