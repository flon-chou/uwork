/** 气泡列表（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.2/§17）。

消费 useActiveChat 的 MessageInfo<ChatMessage>[] store：用户消息右实底（复制/重新编辑），
助手消息左裸排（无操作按钮），系统消息弱化；块渲染统一走 blocks/Blocks。
*/

import { Bubble } from "@ant-design/x";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { UIEventHandler } from "react";
import type { ChatMessage } from "./UWorkChatProvider";
import type { ChatItem, ChatLifecycle, UserMessageAction } from "./model";
import type { MessageAttachmentActions } from "./AttachmentList";
import { AssistantMessageView, UserMessageActions, UserMessageView, SystemBubbleView } from "./blocks/Blocks";
import type { AssistantExtras } from "./blocks/Blocks";

export interface ChatViewProps {
  messages: MessageInfo<ChatMessage>[];
  onUserAction?: (action: UserMessageAction, item: ChatItem) => void;
  /** 助手消息附加视图（权限卡插槽/轮次账本/刷新）由 Chat 组装。 */
  assistantExtras?: (message: ChatMessage) => AssistantExtras | undefined;
  attachmentActions?: MessageAttachmentActions;
  /** 滚动容器 onScroll 透传（U-1 历史触顶自动分页探测用；官方 Bubble.List 事件面）。 */
  onListScroll?: UIEventHandler;
}

function toItem(info: MessageInfo<ChatMessage>): ChatItem {
  const message = info.message;
  return {
    key: String(info.id),
    role: message.role,
    message_id: message.message_id,
    ...(message.reply_id !== undefined ? { reply_id: message.reply_id } : {}),
    lifecycle: message.lifecycle as ChatLifecycle,
    ...(message.terminal !== undefined ? { terminal: message.terminal } : {}),
    blocks: message.blocks,
    ...(message.client_message_id !== undefined ? { client_message_id: message.client_message_id } : {}),
    ...(message.created_at !== undefined ? { created_at: message.created_at } : {}),
    transport: message.transport,
  };
}

/** 消息时间展示（YYYY-MM-DD HH:mm，本地时区；非法/缺省返回空串）。 */
function formatMessageTime(value?: string): string {
  if (value === undefined || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function ChatView({ messages, onUserAction, assistantExtras, attachmentActions, onListScroll }: ChatViewProps) {
  const latestUserId = (() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]?.message;
      if (message?.role === "user") return message.message_id;
    }
    return null;
  })();
  return (
    <Bubble.List
      autoScroll
      onScroll={onListScroll}
      items={messages.map((info) => {
        const item = toItem(info);
        return { key: String(info.id), role: item.role, content: item };
      })}
      role={{
        // 操作行在气泡外壳之外（footer 槽）；显示消息时间，仅最新一条用户消息可重新编辑
        user: (data) => {
          const item = data.content as ChatItem;
          const time = formatMessageTime(item.created_at);
          return {
            placement: "end",
            variant: "filled",
            rootClassName: "uw-chat-user-bubble",
            footerPlacement: "outer-end",
            contentRender: () => <UserMessageView item={item} />,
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
          contentRender: (_content, info) => {
            const entry = messages.find((candidate) => candidate.id === info.key);
            if (entry === undefined) return null;
            const item = toItem(entry);
            return (
              <AssistantMessageView item={item} extras={assistantExtras?.(entry.message)} />
            );
          },
        },
        system: {
          placement: "start", variant: "borderless",
          contentRender: (_content, info) => {
            const entry = messages.find((candidate) => candidate.id === info.key);
            return entry !== undefined ? <SystemBubbleView item={toItem(entry)} /> : null;
          },
        },
      }}
    />
  );
}
