/** 气泡列表（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.2/§17）。

消费 useActiveChat 的 MessageInfo<ChatMessage>[] store：用户消息右实底（复制/重新编辑），
助手消息左裸排（无操作按钮），系统消息弱化；块渲染统一走 blocks/Blocks。
*/

import { Bubble } from "@ant-design/x";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { UIEventHandler } from "react";
import type { ChatMessage } from "./UWorkChatProvider";
import type { ChatItem, ChatLifecycle, RoundSummary, UserMessageAction } from "./model";
import type { MessageAttachmentActions } from "./AttachmentList";
import { AssistantMessageView, UserMessageView, SystemBubbleView } from "./blocks/Blocks";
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
    ...(message.billing !== undefined ? { billing: message.billing as unknown as RoundSummary } : {}),
    transport: message.transport,
  };
}

export function ChatView({ messages, onUserAction, assistantExtras, attachmentActions, onListScroll }: ChatViewProps) {
  return (
    <Bubble.List
      autoScroll
      onScroll={onListScroll}
      items={messages.map((info) => {
        const item = toItem(info);
        return { key: String(info.id), role: item.role, content: item };
      })}
      role={{
        user: {
          placement: "end", variant: "filled",
          contentRender: (_content, info) => {
            const item = messages.find((entry) => entry.id === info.key);
            return item !== undefined ? <UserMessageView item={toItem(item)} onAction={onUserAction} /> : null;
          },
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
