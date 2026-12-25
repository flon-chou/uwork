import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { BubbleListRef } from "@ant-design/x/es/bubble/interface";
import { UserMessageAnchors, userAnchorEntriesOf } from "../UserMessageAnchors";
import type { ChatMessage } from "../UWorkChatProvider";

function userMessage(id: string, markdown: string): ChatMessage {
  return {
    schema_version: 1,
    message_id: id,
    role: "user",
    lifecycle: "completed",
    blocks: [{ type: "text", id: `${id}-b`, markdown, stream_state: "done" }],
    transport: "connected",
  };
}

function anchorFixtures() {
  return userAnchorEntriesOf([
    { id: "m-1", message: userMessage("u-1", "第一条用户消息") },
    { id: "m-2", message: userMessage("u-2", "第二条用户消息\n带换行") },
  ]);
}

function makeListRef(scrollTo = vi.fn()) {
  const box = document.createElement("div");
  document.body.appendChild(box);
  const ref = {
    current: {
      nativeElement: document.createElement("div"),
      scrollBoxNativeElement: box,
      scrollTo,
    } as unknown as BubbleListRef,
  };
  return { ref, box, scrollTo };
}

describe("用户消息锚点", () => {
  it("提取条目仅含用户消息并保留预览文本", () => {
    const entries = userAnchorEntriesOf([
      { id: "a-1", message: { ...userMessage("a-1", "助手消息"), role: "assistant" } },
      { id: "m-1", message: userMessage("u-1", "第一条用户消息") },
    ]);
    expect(entries).toEqual([{ key: "m-1", messageId: "u-1", preview: "第一条用户消息" }]);
  });

  it("只有一条用户消息时不显示锚点", () => {
    const { ref } = makeListRef();
    const { container } = render(
      <UserMessageAnchors entries={[anchorFixtures()[0]!]} listRef={ref} />,
    );
    expect(container.querySelector(".uw-chat-anchors")).toBeNull();
  });

  it("悬停预览、点击经官方 Bubble.List scrollTo(key) 跳转", async () => {
    const { ref, scrollTo } = makeListRef();
    const entries = anchorFixtures();
    render(<UserMessageAnchors entries={entries} listRef={ref} />);
    const nav = screen.getByRole("navigation", { name: "用户消息导航" });
    expect(nav.querySelectorAll(".uw-chat-anchor")).toHaveLength(2);
    const second = screen.getByRole("button", { name: /跳转到第 2 条用户消息/ });
    fireEvent.click(second);
    expect(scrollTo).toHaveBeenCalledWith({ key: "m-2", block: "start" });
    expect(second.getAttribute("aria-current")).toBe("true");
    fireEvent.mouseEnter(second);
    await waitFor(() => expect(document.body.textContent).toContain("第二条用户消息\n带换行"));
  });

  it("滚动时按视口位置高亮当前用户消息", () => {
    const { ref, box } = makeListRef();
    const entries = anchorFixtures();
    const first = document.createElement("div");
    first.dataset.userAnchor = "u-1";
    const second = document.createElement("div");
    second.dataset.userAnchor = "u-2";
    box.append(first, second);
    box.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 400 });
    let secondTop = 300;
    first.getBoundingClientRect = () => ({ top: 10 }) as DOMRect;
    second.getBoundingClientRect = () => ({ top: secondTop }) as DOMRect;

    render(<UserMessageAnchors entries={entries} listRef={ref} />);
    const buttons = screen.getAllByRole("button", { name: /跳转到第/ });
    expect(buttons[0]?.getAttribute("aria-current")).toBe("true");

    secondTop = 20;
    fireEvent.scroll(box);
    expect(buttons[1]?.getAttribute("aria-current")).toBe("true");
    expect(buttons[0]?.getAttribute("aria-current")).toBeNull();
  });
});
