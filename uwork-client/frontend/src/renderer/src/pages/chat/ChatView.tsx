import { Bubble } from "@ant-design/x";
import type { ChatItem } from "./model";
import { ItemBlocks, SystemBubble } from "./blocks/Blocks";

export interface ChatViewProps {
  items: ChatItem[];
  running: boolean;
  onContinue?: () => void;
}

export function ChatView({ items, running, onContinue }: ChatViewProps) {
  return (
    <Bubble.List
      autoScroll
      items={items.map((item) => ({ key: item.key, role: item.role, content: item }))}
      role={{
        user: { placement: "end", variant: "filled", contentRender: (_content, info) => {
          const item = info.key ? items.find((entry) => entry.key === info.key) : undefined;
          return item ? <ItemBlocks item={item} running={false} /> : null;
        } },
        assistant: { placement: "start", variant: "borderless", contentRender: (_content, info) => {
          const item = info.key ? items.find((entry) => entry.key === info.key) : undefined;
          return item ? <ItemBlocks item={item} running={running} onContinue={onContinue} /> : null;
        } },
        system: { placement: "start", contentRender: (_content, info) => {
          const item = info.key ? items.find((entry) => entry.key === info.key) : undefined;
          return item ? <SystemBubble item={item} onContinue={onContinue} /> : null;
        } },
      }}
    />
  );
}
