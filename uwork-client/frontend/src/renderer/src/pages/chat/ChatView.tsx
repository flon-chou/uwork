/** 气泡列表（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.2/§17）。

消费 useActiveChat 的 MessageInfo<ChatMessage>[] store：用户消息右实底（复制/重新编辑），
助手消息左裸排（终态 footer 复制/分支与结束时间），系统消息弱化；块渲染统一走 blocks/Blocks。
*/

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Bubble } from "@ant-design/x";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { BubbleListRef } from "@ant-design/x/es/bubble/interface";
import type { UIEventHandler } from "react";
import { deriveRounds } from "./UWorkChatProvider";
import type { ChatMessage } from "./UWorkChatProvider";
import type { ChatItem, UserMessageAction } from "./model";
import type { MessageAttachmentActions } from "./AttachmentList";
import { ActivityIndicator, AssistantFooter, AssistantMessageView, isTerminalLifecycle, runningOf, UserAttachmentStrip, UserMessageActions, UserMessageView, SystemBubbleView } from "./blocks/Blocks";
import type { AssistantExtras, TerminalActions, InlineAction } from "./blocks/Blocks";
import { isUnstartedPlaceholder, toChatItem } from "./pendingTerminal";
import { parseTimestamp } from "../../format/datetime";

export interface ChatViewProps {
  messages: MessageInfo<ChatMessage>[];
  /** 会话标识（切换会话/首次打开首批消息落地时瞬时定位视觉底部）。 */
  sessionKey?: string;
  /** 外部持有官方 Bubble.List ref（用户消息锚点经官方 scrollTo 跳转共用）。 */
  listRef?: RefObject<BubbleListRef | null>;
  onUserAction?: (action: UserMessageAction, item: ChatItem) => void;
  /** 失败终态「重试」：以新幂等键重发该轮前的用户消息（编辑入口复用 onUserAction）。 */
  onTerminalRetry?: (item: ChatItem) => void;
  /** unknown 发送「核对」：消费 chat.reconcile 后再决定重试/编辑。 */
  onTerminalReconcile?: (item: ChatItem) => void;
  /** 准入 unknown「重新核对」：消费既有轮读端点后按真实状态刷新。 */
  onTerminalRecheck?: (item: ChatItem) => void;
  /** 助手消息附加视图（权限卡插槽/轮次账本/刷新）由 Chat 组装。 */
  assistantExtras?: (message: ChatMessage) => AssistantExtras | undefined;
  attachmentActions?: MessageAttachmentActions;
  /** 滚动容器 onScroll 透传（U-1 历史触顶自动分页探测用；官方 Bubble.List 事件面）。 */
  onListScroll?: UIEventHandler;
  /** 发送框上方提示条当前接管的待处理终态键；该条动作不在气泡 footer 重复（2026-12-15 提示条整改）。 */
  noticeOwnerKey?: string | null;
  /** 提示条关闭时改由气泡结论行内联承接动作的待处理终态键。 */
  inlineOwnerKey?: string | null;
  /** 从助手回复创建分支任务（US-CLI-215；仅完成且有正文的助手消息显示入口）。 */
  onBranch?: (item: ChatItem) => void;
  /** 正在创建分支的消息键（请求中禁用防连点）。 */
  branchingKey?: string | null;
}

/** 终态动作面 → 气泡结论行内联文字动作（提示条关闭后的替代入口）。 */
function inlineActionsOf(actions: TerminalActions | undefined): InlineAction[] | undefined {
  if (actions === undefined) return undefined;
  if (actions.onReconcile !== undefined) return [{ label: "核对", onClick: actions.onReconcile }];
  if (actions.onRecheck !== undefined) return [{ label: "重新核对", onClick: actions.onRecheck }];
  if (!actions.retryable) return undefined;
  const links: InlineAction[] = [];
  if (actions.onRetry !== undefined) links.push({ label: "重试", onClick: actions.onRetry });
  if (actions.onEdit !== undefined) links.push({ label: "编辑后重发", onClick: actions.onEdit });
  return links.length > 0 ? links : undefined;
}

/** 消息时间展示（YYYY-MM-DD HH:mm，本地时区；非法/缺省返回空串）。 */
function formatMessageTime(value?: string): string {
  if (value === undefined || value === "") return "";
  const date = parseTimestamp(value);
  if (date === null) return "";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const FADE_BAND = 24;

export function ChatView({
  messages, sessionKey = "", listRef: externalListRef,
  onUserAction, onTerminalRetry, onTerminalReconcile, onTerminalRecheck,
  assistantExtras, attachmentActions, onListScroll, noticeOwnerKey = null, inlineOwnerKey = null,
  onBranch, branchingKey = null,
}: ChatViewProps) {
  const latestUserId = (() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]?.message;
      if (message?.role === "user") return message.message_id;
    }
    return null;
  })();
  // 未开轮的失败占位不渲染助手气泡（2026-12-24 裁定）：聊天区只留用户消息，
  // 原因与「重试 / 编辑后重发」由发送框上方提示条承接；进行中的占位保留以显示活动指示。
  const visibleMessages = messages.filter((info) => !(
    isUnstartedPlaceholder(info.message) && isTerminalLifecycle(info.message.lifecycle)
  ));
  const visibleCount = visibleMessages.length;
  // 内容不足一屏时靠顶（uw-chat-list-top）；溢出后回退官方默认 packing——column-reverse
  // 容器在 flex-end 下溢出落到不可滚动侧，整列表不可滚且不定位最新（四轮反馈修复）。
  // 同一观察机制上挂下缘渐隐（2026-12 走查：内容在容器底缘被硬裁切）；上缘不渐隐，
  // 用户裁定回原样式。列反向坐标：scrollTop∈[-overflow, 0]（0＝贴最新），下侧被裁量＝-scrollTop
  const internalListRef = useRef<BubbleListRef | null>(null);
  const listRef = externalListRef ?? internalListRef;
  const [topAligned, setTopAligned] = useState(false);
  const updateScrollChrome = useCallback((): void => {
    const root = listRef.current?.nativeElement;
    if (root === undefined || root === null) return;
    const box = root.querySelector<HTMLElement>(".ant-bubble-list-scroll-box");
    const content = root.querySelector<HTMLElement>(".ant-bubble-list-scroll-content");
    if (box === null || content === null) return;
    setTopAligned(content.offsetHeight <= box.clientHeight);
    const hiddenBelow = Math.max(0, -Math.min(box.scrollTop, 0));
    box.classList.toggle("uw-chat-fade-bottom", hiddenBelow > FADE_BAND);
  }, [listRef]);
  useEffect(() => {
    const root = listRef.current?.nativeElement;
    if (root === undefined || root === null || typeof ResizeObserver === "undefined") return undefined;
    const box = root.querySelector<HTMLElement>(".ant-bubble-list-scroll-box");
    const content = root.querySelector<HTMLElement>(".ant-bubble-list-scroll-content");
    if (box === null || content === null) return undefined;
    updateScrollChrome();
    const observer = new ResizeObserver(updateScrollChrome);
    observer.observe(box);
    observer.observe(content);
    box.addEventListener("scroll", updateScrollChrome, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener("scroll", updateScrollChrome);
    };
  }, [listRef, updateScrollChrome]);
  // 消息到达/会话切换后同步靠顶判定，避免旧会话「内容不足一屏」状态在新会话首批消息渲染前残留
  useLayoutEffect(() => {
    updateScrollChrome();
  }, [sessionKey, visibleCount, updateScrollChrome]);
  // 首次打开/切换会话：首批消息落地即瞬时定位视觉底部（官方 Bubble.List scrollTo，不做平滑动画）。
  // Bubble.List 的滚动节点由 ref 回调经状态回填，首帧可能尚未就绪，逐帧重试至就绪（有界）。
  const landedSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (visibleCount === 0 || landedSessionRef.current === sessionKey) return undefined;
    landedSessionRef.current = sessionKey;
    let frame: number | null = null;
    let attempts = 0;
    const land = (): void => {
      const ref = listRef.current;
      if (
        ref === null
        || ref.scrollBoxNativeElement === undefined
        || ref.scrollBoxNativeElement === null
      ) {
        attempts += 1;
        if (attempts <= 30) frame = window.requestAnimationFrame(land);
        return;
      }
      ref.scrollTo({ top: "bottom", behavior: "auto" });
      updateScrollChrome();
    };
    land();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [sessionKey, visibleCount, listRef, updateScrollChrome]);
  // 新用户消息到达时平滑滚到视觉底部（官方 scrollTo，behavior 默认 smooth）；
  // 贴底钉住/上翻锁定/历史前插校正等其余滚动保持原生瞬时，不叠加 scroll-behavior
  const lastUserKeyRef = useRef<string | null>(null);
  const lastSessionKeyRef = useRef(sessionKey);
  useEffect(() => {
    const previous = lastUserKeyRef.current;
    const sessionChanged = lastSessionKeyRef.current !== sessionKey;
    lastSessionKeyRef.current = sessionKey;
    lastUserKeyRef.current = latestUserId;
    if (sessionChanged) return; // 会话切换/首次打开由落地定位接管，不叠加平滑动画
    if (previous !== null && latestUserId !== null && previous !== latestUserId) {
      const ref = listRef.current;
      if (
        ref !== null
        && ref.scrollBoxNativeElement !== undefined
        && ref.scrollBoxNativeElement !== null
      ) {
        ref.scrollTo({ top: "bottom" });
      }
    }
  }, [latestUserId, sessionKey, listRef]);
  // 「最新可重发终态」：仅最后一条终态助手消息给重试/编辑（§11.17.8），历史终态只复制
  const latestTerminalKey = (() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const entry = messages[index];
      if (entry === undefined || entry.message.role !== "assistant") continue;
      if (isTerminalLifecycle(entry.message.lifecycle)) return String(entry.id);
    }
    return null;
  })();
  const precedingUserOf = (key: string): ChatItem | null => {
    const index = messages.findIndex((candidate) => candidate.id === key);
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = messages[cursor];
      if (candidate?.message.role === "user") return toChatItem(candidate);
    }
    return null;
  };
  /**
   * 终态操作：核对/重新核对不重发，任何终态消息都保留；重试与编辑后重发只给最新终态。
   * 工具级非致命错误不落到这里——轮失败只由轮终态事实判定。
   */
  const terminalActionsOf = (item: ChatItem, entry: MessageInfo<ChatMessage>): TerminalActions | undefined => {
    const failed = item.lifecycle === "error" || item.lifecycle === "admission_rejected";
    const resultUnknown = item.terminal?.stop_reason === "CHAT_RESULT_UNKNOWN";
    const admissionUnknown = item.terminal?.finished_reason === "admission_unknown"
      || item.terminal?.stop_reason === "CHAT_ADMISSION_UNKNOWN";
    const retryItem = precedingUserOf(String(entry.id));
    if (resultUnknown && retryItem !== null && onTerminalReconcile !== undefined) {
      return { retryable: false, onReconcile: () => onTerminalReconcile(retryItem) };
    }
    if (admissionUnknown && item.reply_id !== undefined && onTerminalRecheck !== undefined) {
      return { retryable: false, onRecheck: () => onTerminalRecheck(item) };
    }
    if (!failed || resultUnknown || admissionUnknown) return undefined;
    if (String(entry.id) !== latestTerminalKey || retryItem === null) return undefined;
    return {
      retryable: true,
      onRetry: () => onTerminalRetry?.(retryItem),
      onEdit: () => onUserAction?.("edit", retryItem),
    };
  };
  return (
    <Bubble.List
      ref={listRef}
      autoScroll
      className={topAligned ? "uw-chat-list-top" : undefined}
      onScroll={onListScroll}
      items={visibleMessages.map((info) => {
        const item = toChatItem(info);
        const extras = item.role === "assistant" ? assistantExtras?.(info.message) : undefined;
        // 首帧前无可见内容占位走官方 Bubble loading：loadingRender 承载唯一活动指示（图标＋阶段文案）。
        // 可见性按 deriveRounds 判（隐藏清单工具与挂起 HITL 块不渲染为内容）。
        const pendingLoading = item.role === "assistant"
          && runningOf(item, extras)
          && deriveRounds(item.blocks).length === 0;
        return {
          key: String(info.id),
          role: item.role,
          content: item,
          ...(pendingLoading
            ? {
                loading: true,
                loadingRender: () => (
                  <div className="uw-chat-assistant-loading" aria-busy="true">
                    <ActivityIndicator item={item} extras={extras} />
                  </div>
                ),
              }
            : {}),
        };
      })}
      role={{
        // 操作行在气泡外壳之外（footer 槽）；显示消息时间，仅最新一条用户消息可重新编辑
        user: (data) => {
          const item = data.content as ChatItem;
          const time = formatMessageTime(item.created_at);
          const hasAttachmentStrip = attachmentActions !== undefined
            && item.blocks.some((block) => block.type === "attachment");
          return {
            placement: "end",
            variant: "filled",
            rootClassName: "uw-chat-user-bubble",
            footerPlacement: "outer-end",
            // 附件条挂 header 槽（气泡背景之外）贴右；无附件时不占槽，避免空 header 留白
            ...(hasAttachmentStrip
              ? { header: () => <UserAttachmentStrip item={item} attachmentActions={attachmentActions} /> }
              : {}),
            contentRender: () => <UserMessageView item={item} attachmentActions={attachmentActions} />,
            footer: () => (
              <UserMessageActions
                item={item}
                time={time}
                editable={item.message_id === latestUserId}
                onAction={onUserAction}
              />
            ),
          };
        },
        assistant: {
          placement: "start", variant: "borderless",
          rootClassName: "uw-chat-assistant-bubble",
          footerPlacement: "outer-start",
          contentRender: (_content, info) => {
            const entry = messages.find((candidate) => candidate.id === info.key);
            if (entry === undefined) return null;
            const item = toChatItem(entry);
            const key = String(entry.id);
            return (
              <AssistantMessageView
                item={item}
                extras={assistantExtras?.(entry.message)}
                attachmentActions={attachmentActions}
                inlineActions={key === inlineOwnerKey ? inlineActionsOf(terminalActionsOf(item, entry)) : undefined}
              />
            );
          },
          // 活动指示只在消息末尾一处：首帧前无内容走官方 Bubble loading（loadingRender），
          // 有内容后运行态在内容外下方 footer 行内（W7b/W9）；终态动作由提示条承接，
          // 仅非最新 unknown 终态保留按消息的核对入口（2026-12-15 提示条整改）
          footer: (_content, info) => {
            const entry = messages.find((candidate) => candidate.id === info.key);
            if (entry === undefined) return null;
            const item = toChatItem(entry);
            const key = String(entry.id);
            const owned = key === noticeOwnerKey || key === inlineOwnerKey;
            return (
              <AssistantFooter
                item={item}
                extras={assistantExtras?.(entry.message)}
                terminalActions={owned ? undefined : terminalActionsOf(item, entry)}
                onBranch={onBranch === undefined ? undefined : () => onBranch(item)}
                branching={branchingKey === key}
              />
            );
          },
        },
        system: {
          placement: "start", variant: "borderless",
          contentRender: (_content, info) => {
            const entry = messages.find((candidate) => candidate.id === info.key);
            return entry !== undefined ? <SystemBubbleView item={toChatItem(entry)} /> : null;
          },
        },
      }}
    />
  );
}
