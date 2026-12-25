/** 用户消息锚点（右侧纵向刻度条，用户消息 ≥2 时显示）。
 *
 * 只做导航：刻度随滚动高亮当前消息；悬停/聚焦经官方 Popover 预览消息文本；
 * 点击经官方 Bubble.List `scrollTo({ key, block: "start" })` 平滑定位。
 * 滚动容器与跳转 ref 均取官方 BubbleListRef 暴露面，不自建滚动实现。
 */

import { useEffect, useRef, useState, type RefObject } from "react";
import { Popover } from "antd";
import type { BubbleListRef } from "@ant-design/x/es/bubble/interface";
import type { ChatMessage } from "./UWorkChatProvider";

export interface UserAnchorEntry {
  /** Bubble.List item key（官方 scrollTo key 口径）。 */
  key: string;
  /** 用户消息 message_id（卡片 DOM data-user-anchor 定位用）。 */
  messageId: string;
  preview: string;
}

function userPreviewOf(message: ChatMessage): string {
  const parts: string[] = [];
  for (const block of message.blocks) {
    if (block.type === "text") parts.push(block.markdown);
    else if (block.type === "capability") parts.push(`[${block.display_name}]`);
    else if (block.type === "attachment") parts.push(`[${block.name}]`);
  }
  return parts.join("\n").trim();
}

/** 从消息列表提取用户消息锚点条目（仅 role=user，顺序与列表一致）。 */
export function userAnchorEntriesOf(
  messages: ReadonlyArray<{ id: string | number; message: ChatMessage }>,
): UserAnchorEntry[] {
  const entries: UserAnchorEntry[] = [];
  for (const info of messages) {
    if (info.message.role !== "user") continue;
    entries.push({
      key: String(info.id),
      messageId: info.message.message_id,
      preview: userPreviewOf(info.message),
    });
  }
  return entries;
}

/** 当前激活锚点：视口上 35% 线以上（含）的最后一条用户消息；无则首条。 */
function activeIndexIn(box: HTMLElement, entries: UserAnchorEntry[]): number {
  const targets = new Map<string, HTMLElement>();
  box.querySelectorAll<HTMLElement>("[data-user-anchor]").forEach((node) => {
    const id = node.dataset.userAnchor;
    if (id !== undefined && id !== "") targets.set(id, node);
  });
  const threshold = box.getBoundingClientRect().top + box.clientHeight * 0.35;
  let active = 0;
  entries.forEach((entry, index) => {
    const target = targets.get(entry.messageId);
    if (target !== undefined && target.getBoundingClientRect().top <= threshold) active = index;
  });
  return active;
}

export function UserMessageAnchors({ entries, listRef }: {
  entries: UserAnchorEntry[];
  listRef: RefObject<BubbleListRef | null>;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const entriesKey = entries.map((entry) => `${entry.key}:${entry.messageId}`).join("|");

  useEffect(() => {
    if (entriesRef.current.length <= 1) return undefined;
    let frame: number | null = null;
    let box: HTMLElement | null = null;
    let listener: (() => void) | null = null;
    let attempts = 0;
    const update = (): void => {
      if (box !== null) setActiveIndex(activeIndexIn(box, entriesRef.current));
    };
    const attach = (): void => {
      const candidate = listRef.current?.scrollBoxNativeElement;
      if (candidate === undefined || candidate === null) {
        attempts += 1;
        if (attempts <= 30) frame = window.requestAnimationFrame(attach);
        return;
      }
      box = candidate;
      update();
      listener = () => update();
      box.addEventListener("scroll", listener, { passive: true });
    };
    attach();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      if (box !== null && listener !== null) box.removeEventListener("scroll", listener);
    };
  }, [entriesKey, listRef]);

  if (entries.length <= 1) return null;

  const jumpTo = (entry: UserAnchorEntry, index: number): void => {
    setActiveIndex(index);
    listRef.current?.scrollTo({ key: entry.key, block: "start" });
  };

  return (
    <nav className="uw-chat-anchors" aria-label="用户消息导航">
      {entries.map((entry, index) => {
        const flat = entry.preview.replace(/\s+/g, " ").trim();
        const label = `跳转到第 ${String(index + 1)} 条用户消息：${flat === "" ? "无文本内容" : flat.slice(0, 60)}`;
        return (
          <Popover
            key={entry.key}
            content={(
              <div className="uw-chat-anchor-preview">
                {entry.preview === "" ? "（无文本内容）" : entry.preview}
              </div>
            )}
            placement="left"
            arrow={false}
            trigger={["hover", "focus"]}
            overlayClassName="uw-chat-anchor-popover"
            mouseEnterDelay={0.15}
          >
            <button
              type="button"
              className="uw-chat-anchor"
              aria-label={label}
              aria-current={activeIndex === index ? "true" : undefined}
              onClick={() => jumpTo(entry, index)}
            >
              <span className="uw-chat-anchor-tick" aria-hidden="true" />
            </button>
          </Popover>
        );
      })}
    </nav>
  );
}
