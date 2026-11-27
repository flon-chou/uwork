import type { ReactNode } from "react";

export interface TextBlock { type: "text"; markdown: string }
export interface ThinkingBlock { type: "thinking"; text: string; done: boolean }
export interface ToolBlock { type: "tool"; call: { id: string; name: string; input: string }; result?: string; state: string }
export interface NoticeBlock { type: "notice"; level: "info" | "warning" | "error"; text: string; action?: "recharge" | "continue" | "details" }
export type ChatBlock = TextBlock | ThinkingBlock | ToolBlock | NoticeBlock;

export interface ChatItem {
  key: string;
  role: "user" | "assistant" | "system";
  blocks: ChatBlock[];
}

export interface ChatViewProps {
  items: ChatItem[];
  running: boolean;
  onContinue?: () => void;
}

export type BlockRenderer = (block: ChatBlock) => ReactNode;
