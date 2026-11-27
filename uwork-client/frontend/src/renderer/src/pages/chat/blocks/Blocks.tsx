import { Actions, Bubble, Think, ThoughtChain } from "@ant-design/x";
import { Button, Typography } from "antd";
import { XMarkdown } from "@ant-design/x-markdown";
import { Link } from "react-router";
import type { ChatBlock, ChatItem } from "../model";

export function TextBlockView({ markdown, streaming }: { markdown: string; streaming: boolean }) {
  return <XMarkdown content={markdown} streaming={{ hasNextChunk: streaming, typewriter: true, tail: false, incompleteMarkdown: "complete" }} />;
}

export function ThinkingBlockView({ text, done }: { text: string; done: boolean }) {
  return <Think title={done ? "思考完成" : "正在思考"} loading={!done} defaultExpanded={false}>{text}</Think>;
}

export function ToolBlockView({ block }: { block: Extract<ChatBlock, { type: "tool" }> }) {
  return (
    <ThoughtChain items={[{ key: block.call.id, title: block.call.name, description: block.call.input || undefined,
      content: block.result, status: block.state === "success" ? "success" : block.state === "error" ? "error" : "loading" }]} />
  );
}

export function NoticeBlockView({ block, onContinue }: { block: Extract<ChatBlock, { type: "notice" }>; onContinue?: () => void }) {
  return (
    <div className="uw-chat-notice" data-level={block.level}>
      <Typography.Text type={block.level === "error" ? "danger" : block.level === "warning" ? "warning" : "secondary"}>{block.text}</Typography.Text>
      {block.action === "recharge" && <Link to="/billing?tab=usage">去充值</Link>}
      {block.action === "continue" && <Button size="small" onClick={onContinue}>继续此任务</Button>}
      {block.action === "details" && <Link to="/billing?tab=usage">消耗明细</Link>}
    </div>
  );
}

export function ItemBlocks({ item, running, onContinue }: { item: ChatItem; running: boolean; onContinue?: () => void }) {
  return (
    <div className="uw-chat-blocks">
      {item.blocks.map((block, index) => {
        if (block.type === "text") return <TextBlockView key={index} markdown={block.markdown} streaming={running && index === item.blocks.length - 1} />;
        if (block.type === "thinking") return <ThinkingBlockView key={index} {...block} />;
        if (block.type === "tool") return <ToolBlockView key={index} block={block} />;
        return <NoticeBlockView key={index} block={block} onContinue={onContinue} />;
      })}
      {item.role === "assistant" && !running && (
        <Actions items={[{ key: "copy", label: "复制", onItemClick: () => {
          const text = item.blocks.map((block) => block.type === "text" ? block.markdown : block.type === "thinking" ? block.text : block.type === "tool" ? block.result ?? "" : block.text).join("\n");
          void navigator.clipboard?.writeText(text);
        } }]} />
      )}
    </div>
  );
}

export function SystemBubble({ item, onContinue }: { item: ChatItem; onContinue?: () => void }) {
  return <Bubble content={<ItemBlocks item={item} running={false} onContinue={onContinue} />} variant="borderless" />;
}
