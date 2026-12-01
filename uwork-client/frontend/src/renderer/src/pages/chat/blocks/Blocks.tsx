/** 气泡块编排（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.3/§12.4/§17）。

- Think 用于单思考块、ThoughtChain 用于多步工具链（官方折叠原语，不依赖 CSS 旋转）；
- 运行中当前步骤可展开；终态后思考块与工具链默认折叠，最终回复正文保持展开（§5.3）；
- 终态提示＝气泡内弱化文字（TerminalBlock/notice），不用 Alert/顶部横幅；
- 用户消息 Actions 仅复制/重新编辑；LLM 回复不渲染 Actions、不渲染「消耗明细」链接（红线）；
- text 块经 XMarkdown 渲染，安全配置（escapeRawHtml/链接门/图片屏蔽）统一来自 markdownConfig（Task 13）。
*/

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Bubble, Think, ThoughtChain } from "@ant-design/x";
import { Typography } from "antd";
import { CopyOutlined, EditOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { FileCard } from "@ant-design/x";
import { markdownConfig, markdownStreaming } from "../markdownConfig";
import { terminalUserText } from "../model";
import type { ChatBlock, ChatItem, RoundSummary, TerminalBlock, UserMessageAction } from "../model";
import { RoundSummaryView } from "../RoundSummary";
import { MessageAttachmentList } from "../AttachmentList";
import type { MessageAttachmentActions } from "../AttachmentList";
import type { AttachmentView } from "../../../api";

/** 领域进行中生命周期（决定思考/工具链默认展开）。 */
const ACTIVE_LIFECYCLES = new Set([
  "running", "awaiting_permission", "awaiting_external_result", "waiting_admission", "resumed", "draft",
]);

/** text 块渲染：安全配置＋流式参数统一来自 markdownConfig（hasNextChunk 由 stream_state 派生）。 */
export function TextBlockView({ markdown, streaming }: { markdown: string; streaming: boolean }) {
  return (
    <XMarkdown {...markdownConfig} content={markdown} streaming={markdownStreaming(streaming)} />
  );
}

export function ThinkingBlockView({ text, streaming, expanded }: {
  text: string; streaming: boolean; expanded: boolean;
}) {
  return (
    <Think title={streaming ? "正在思考" : "思考完成"} loading={streaming}
      defaultExpanded={expanded} blink={streaming}>{text}</Think>
  );
}

const TOOL_STATUS: Record<string, "loading" | "success" | "error" | "abort"> = {
  running: "loading", pending: "loading", success: "success", error: "error",
  denied: "error", interrupted: "abort",
};

export function ToolBlockView({ block, expanded }: {
  block: Extract<ChatBlock, { type: "tool" }>; expanded: boolean;
}) {
  return (
    <ThoughtChain
      defaultExpandedKeys={expanded ? [block.id] : []}
      items={[{
        key: block.id,
        collapsible: true,
        title: block.title,
        description: block.summary !== "" ? block.summary : undefined,
        content: block.result_summary !== undefined && block.result_summary !== ""
          ? <Typography.Text type="secondary">{block.result_summary}</Typography.Text>
          : undefined,
        status: TOOL_STATUS[block.state] ?? "pending",
      }]}
    />
  );
}

export function NoticeBlockView({ block }: { block: Extract<ChatBlock, { type: "notice" }> }) {
  return (
    <div className="uw-chat-notice" data-level={block.level}>
      <Typography.Text type={block.level === "error" ? "danger" : block.level === "warning" ? "warning" : "secondary"}>
        {block.text}
      </Typography.Text>
    </div>
  );
}

export function TerminalBlockView({ block }: { block: TerminalBlock }) {
  return (
    <Typography.Text type="secondary" className="uw-chat-terminal" role="status" data-reason={block.finished_reason}>
      {block.user_text}
    </Typography.Text>
  );
}

export function UnsupportedBlockView({ block }: { block: Extract<ChatBlock, { type: "unsupported" }> }) {
  return <Typography.Text type="secondary">{block.hint}</Typography.Text>;
}

/** 消息附件块 → 安全元数据视图（FileCard；动作由 Chat 接桥）。 */
function attachmentViewsOf(blocks: ChatBlock[]): AttachmentView[] {
  return blocks.flatMap((block) => (
    block.type === "attachment"
      ? [{
          attachment_id: block.attachment_id, name: block.name, size: block.size,
          mime: block.mime, status: block.status,
        }]
      : []
  ));
}

function textOf(blocks: ChatBlock[]): string {
  return blocks.map((block) => (block.type === "text" ? block.markdown : "")).join("\n").trim();
}

export interface ItemBlocksProps {
  blocks: ChatBlock[];
  running: boolean;
  attachmentActions?: MessageAttachmentActions;
}

export function ItemBlocks({ blocks, running, attachmentActions }: ItemBlocksProps) {
  return (
    <div className="uw-chat-blocks">
      {blocks.map((block) => {
        // U-3：块容器按类型包裹（data-block-type），宽度/节奏约束统一走 chat.css，不改块状态机/事件语义
        const inner = (() => {
          if (block.type === "text") {
            return <TextBlockView markdown={block.markdown} streaming={block.stream_state === "streaming"} />;
          }
          if (block.type === "thinking") {
            return <ThinkingBlockView text={block.text} streaming={block.stream_state === "streaming"} expanded={running} />;
          }
          if (block.type === "tool") return <ToolBlockView block={block} expanded={running} />;
          if (block.type === "attachment" && attachmentActions !== undefined) {
            return <MessageAttachmentList attachments={attachmentViewsOf([block])} actions={attachmentActions} />;
          }
          if (block.type === "notice") return <NoticeBlockView block={block} />;
          if (block.type === "terminal") return <TerminalBlockView block={block} />;
          return <UnsupportedBlockView block={block as Extract<ChatBlock, { type: "unsupported" }>} />;
        })();
        return (
          <div key={block.id} className="uw-chat-block" data-block-type={block.type}>{inner}</div>
        );
      })}
    </div>
  );
}

/** 编辑锁定上下文：编辑流/恢复态期间禁用用户消息「重新编辑」入口（§9.1；值＝是否锁定）。 */
export const EditGateContext = createContext(false);

/** 用户消息：正文＋附件＋复制/重新编辑（§17：仅这两个操作；原生按钮保证可达与可访问名）。
 * 复制失败只显示短暂提示且不改消息内容；编辑锁定时「重新编辑」置灰。 */
export function UserMessageView({ item, onAction }: {
  item: ChatItem;
  onAction?: (action: UserMessageAction, item: ChatItem) => void;
}) {
  const blocks: ChatBlock[] = item.blocks;
  const editLocked = useContext(EditGateContext);
  const [copyFailed, setCopyFailed] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
  }, []);
  const copyText = (): void => {
    const done = (ok: boolean): void => {
      setCopyFailed(!ok); // 失败短暂提示，不改消息内容（§17）
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyFailed(false), 2000);
    };
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      navigator.clipboard.writeText(textOf(blocks)).then(() => done(true), () => done(false));
      return;
    }
    done(false);
  };
  return (
    <div className="uw-chat-user-blocks">
      <ItemBlocks blocks={blocks} running={false} />
      <div className="uw-chat-user-actions">
        <button type="button" className="uw-chat-user-action" title="复制" aria-label="复制" onClick={copyText}>
          <CopyOutlined />
        </button>
        <button type="button" className="uw-chat-user-action" title="重新编辑" aria-label="重新编辑"
          disabled={editLocked} onClick={() => onAction?.("edit", item)}>
          <EditOutlined />
        </button>
        {copyFailed && (
          <Typography.Text type="secondary" role="status" className="uw-chat-copy-failed">
            复制失败，请重试
          </Typography.Text>
        )}
      </div>
    </div>
  );
}

export interface AssistantExtras {
  lifecycle: string;
  billing?: RoundSummary;
  onRoundRefresh?: () => void;
  permissionSlots?: React.ReactNode;
}

/** 助手消息：块编排＋终态弱文字＋轮次账本＋权限卡插槽（无操作按钮/无消耗明细链接）。 */
export function AssistantMessageView({ item, extras }: {
  item: ChatItem;
  extras?: AssistantExtras;
}) {
  const running = ACTIVE_LIFECYCLES.has(item.lifecycle) || extras?.lifecycle === "running";
  const hasTerminalBlock = item.blocks.some((block) => block.type === "terminal");
  const terminalFromMessage = !hasTerminalBlock && item.terminal !== undefined
    ? terminalUserText(item.lifecycle, item.terminal.stop_reason)
    : "";
  return (
    <div className="uw-chat-assistant-blocks" data-lifecycle={item.lifecycle} aria-busy={running}>
      <ItemBlocks blocks={item.blocks} running={running} />
      {terminalFromMessage !== "" && (
        <Typography.Text type="secondary" className="uw-chat-terminal" role="status">
          {terminalFromMessage}
        </Typography.Text>
      )}
      {extras?.permissionSlots}
      {extras?.billing !== undefined && (
        <RoundSummaryView summary={extras.billing} onRefresh={extras.onRoundRefresh} />
      )}
    </div>
  );
}

export function SystemBubbleView({ item }: { item: ChatItem }) {
  return (
    <Bubble variant="borderless" content={<ItemBlocks blocks={item.blocks} running={false} />} />
  );
}

/** 终态口径（供 Chat.tsx 折叠规则/轮询判定共用）。 */
export function isTerminalLifecycle(lifecycle: string): boolean {
  return !ACTIVE_LIFECYCLES.has(lifecycle);
}
