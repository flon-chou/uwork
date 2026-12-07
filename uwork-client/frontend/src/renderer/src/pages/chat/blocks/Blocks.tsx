/** 气泡块编排（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.3/§12.4/§17）。

- 执行链按段聚合（2026-12-02 七轮反馈，deriveRounds）：连续 thinking/tool 游程＝过程组
  （组头＝状态词＋计数副串、组内「深度思考」行），叙事夹间常显，链级头仅终态在位；
  不再使用 Think/ThoughtChain；
- 终态提示＝气泡内弱化文字（TerminalBlock/notice），不用 Alert/顶部横幅；
- 用户消息操作仅复制/重新编辑（icon 按钮，hover/焦点显现）；LLM 回复不渲染操作按钮、
  不渲染「消耗明细」链接（红线）；
- 助手 text 块经 XMarkdown 渲染，安全配置（escapeRawHtml/链接门/图片屏蔽）统一来自 markdownConfig（Task 13）；
  用户正文例外＝纯文本（七轮反馈 R5），不走 markdown。
*/

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Bubble } from "@ant-design/x";
import { Button, Modal, Typography } from "antd";
import { CopyOutlined, EditOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownConfig, markdownStreaming } from "../markdownConfig";
import { providerErrorSuggestion, providerErrorTitle, terminalUserText } from "../model";
import type { ProviderError } from "../../../../../shared/chat-capabilities";
import type { ChatBlock, ChatItem, TerminalBlock, UserMessageAction } from "../model";
import { deriveRounds } from "../UWorkChatProvider";
import { groupStatusOf, HitlReceipt, ProcessGroup, TurnHeader } from "./ProcessBlocks";
import { MessageAttachmentList } from "../AttachmentList";
import type { MessageAttachmentActions } from "../AttachmentList";
import type { AttachmentView } from "../../../api";
import { CapabilityChip } from "../../../components/CapabilityChip";

/** 领域进行中生命周期（决定折叠组默认展开）。 */
export interface TerminalActions {
  retryable: boolean;
  onRetry?: () => void;
  onEdit?: () => void;
  /** unknown 发送：先核对再决定重试/编辑，不自动重发（§11.17.8）。 */
  onReconcile?: () => void;
  /** 准入未知：重查云端轮状态后按真实状态刷新，不重发决定（§11.17.8）。 */
  onRecheck?: () => void;
}

const TerminalActionsContext = createContext<TerminalActions | undefined>(undefined);

function TerminalActionsRow({ actions }: { actions: TerminalActions }) {
  const editLocked = useContext(EditGateContext);
  if (actions.onReconcile !== undefined) {
    return (
      <div className="uw-chat-terminal-actions">
        <Button type="link" size="small" disabled={editLocked} onClick={actions.onReconcile}>
          核对
        </Button>
      </div>
    );
  }
  if (actions.onRecheck !== undefined) {
    return (
      <div className="uw-chat-terminal-actions">
        <Button type="link" size="small" disabled={editLocked} onClick={actions.onRecheck}>
          重新核对
        </Button>
      </div>
    );
  }
  if (!actions.retryable) return null;
  return (
    <div className="uw-chat-terminal-actions">
      <Button type="link" size="small" disabled={editLocked} onClick={actions.onRetry}>
        重试
      </Button>
      <Button type="link" size="small" disabled={editLocked} onClick={actions.onEdit}>
        编辑后重发
      </Button>
    </div>
  );
}

const ACTIVE_LIFECYCLES = new Set([
  "running", "awaiting_permission", "awaiting_external_result", "waiting_admission", "resumed", "draft",
]);

/** 用户正文限高触发阈值（字符数；超限截断＋查看详情入口，五轮反馈；走查可校准）。 */
const USER_TEXT_CLAMP_CHARS = 160;

/** text 块渲染：安全配置＋流式参数统一来自 markdownConfig（hasNextChunk 由 stream_state 派生）。 */
export function TextBlockView({ markdown, streaming }: { markdown: string; streaming: boolean }) {
  return (
    <XMarkdown {...markdownConfig} content={markdown} streaming={markdownStreaming(streaming)} />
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

/** 供应商错误卡（client-ui §4）：类型标题＋公开原文＋建议＋业务码；气泡内弱化呈现。 */
export function ProviderErrorNotice({ error }: { error: ProviderError }) {
  return (
    <div className="uw-chat-provider-error" role="status" data-error-type={error.error_type}>
      <div className="uw-chat-provider-error-head">
        <Typography.Text type="danger" className="uw-chat-provider-error-title">
          {providerErrorTitle(error.error_type)}
        </Typography.Text>
        {error.provider_code !== "" && (
          <Typography.Text type="secondary" className="uw-chat-provider-error-code">
            业务码 {error.provider_code}
          </Typography.Text>
        )}
      </div>
      {error.detail !== "" && (
        <Typography.Text type="secondary" className="uw-chat-provider-error-detail">
          {error.detail}
        </Typography.Text>
      )}
      <Typography.Text type="secondary" className="uw-chat-provider-error-suggestion">
        {providerErrorSuggestion(error.suggestion)}
      </Typography.Text>
    </div>
  );
}

export function TerminalBlockView({ block }: { block: TerminalBlock }) {
  const actions = useContext(TerminalActionsContext);
  const body = block.provider_error !== undefined && block.finished_reason === "error"
    ? <ProviderErrorNotice error={block.provider_error} />
    : (
      <Typography.Text type="secondary" className="uw-chat-terminal" role="status" data-reason={block.finished_reason}>
        {block.user_text}
      </Typography.Text>
    );
  return <>{body}{actions !== undefined && <TerminalActionsRow actions={actions} />}</>;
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
  return blocks.map((block) => (
    block.type === "text" ? block.markdown
      : block.type === "capability" ? `[${block.display_name}]` : ""
  )).join("").trim();
}

/** 单块渲染（非聚合位：用户/系统消息与助手最终回复、附件、notice、终态）。 */
function BlockView({ block, attachmentActions }: {
  block: ChatBlock;
  attachmentActions?: MessageAttachmentActions;
}) {
  if (block.type === "text") {
    return <TextBlockView markdown={block.markdown} streaming={block.stream_state === "streaming"} />;
  }
  if (block.type === "attachment" && attachmentActions !== undefined) {
    return <MessageAttachmentList attachments={attachmentViewsOf([block])} actions={attachmentActions} />;
  }
  if (block.type === "capability") {
    return <CapabilityChip kind={block.kind} iconKey={block.icon_key} name={block.display_name} />;
  }
  if (block.type === "notice") return <NoticeBlockView block={block} />;
  if (block.type === "terminal") return <TerminalBlockView block={block} />;
  if (block.type === "thinking") {
    return <TextBlockView markdown={block.text} streaming={block.stream_state === "streaming"} />;
  }
  if (block.type === "tool") {
    return <Typography.Text type="secondary">{block.title}</Typography.Text>;
  }
  return <UnsupportedBlockView block={block as Extract<ChatBlock, { type: "unsupported" }>} />;
}

export interface ItemBlocksProps {
  blocks: ChatBlock[];
  attachmentActions?: MessageAttachmentActions;
}

export function ItemBlocks({ blocks, attachmentActions }: ItemBlocksProps) {
  return (
    <div className="uw-chat-blocks">
      {blocks.map((block) => (
        // U-3：块容器按类型包裹（data-block-type），宽度/节奏约束统一走 chat.css
        <div key={block.id} className="uw-chat-block" data-block-type={block.type}>
          <BlockView block={block} attachmentActions={attachmentActions} />
        </div>
      ))}
    </div>
  );
}

/** 编辑锁定上下文：编辑流/恢复态期间禁用用户消息「重新编辑」入口（§9.1；值＝是否锁定）。 */
export const EditGateContext = createContext(false);

/** 用户消息：正文纯文本贴内容＋限高详情弹窗（七轮反馈 R5/F6；操作按钮在气泡外 footer 槽）。

- 正文＝纯文本（``white-space: pre-wrap`` 保留换行，不走 markdown：段落/空行不再撑高气泡）；
- 附件卡行不在气泡内，改挂 Bubble header 槽（气泡背景之外，见 ``UserAttachmentStrip``）；
- 正文超 ``USER_TEXT_CLAMP_CHARS`` 时容器限高截断＋弱化「查看详情」入口，弹窗内
  全文走 markdownConfig 安全配置，footer 仅关闭。
*/
export function UserMessageView({ item, attachmentActions }: {
  item: ChatItem;
  attachmentActions?: MessageAttachmentActions;
}) {
  const [detailOpen, setDetailOpen] = useState(false);
  const text = textOf(item.blocks);
  const hasCapabilities = item.blocks.some((block) => block.type === "capability");
  const otherBlocks = item.blocks.filter((block) => block.type !== "text" && block.type !== "attachment" && block.type !== "capability");
  const clamped = text.length > USER_TEXT_CLAMP_CHARS;
  return (
    <div className="uw-chat-user-blocks">
      <div className="uw-chat-user-content" data-clamped={clamped || undefined}>
        {hasCapabilities ? (
          <div className="uw-chat-user-text uw-chat-user-mixed">
            {item.blocks.map((block) => (
              block.type === "text" ? <span key={block.id}>{block.markdown}</span>
                : block.type === "capability" ? <CapabilityChip key={block.id} kind={block.kind} iconKey={block.icon_key} name={block.display_name} />
                  : null
            ))}
          </div>
        ) : text !== "" && <div className="uw-chat-user-text">{text}</div>}
        {otherBlocks.length > 0 && (
          <ItemBlocks blocks={otherBlocks} attachmentActions={attachmentActions} />
        )}
      </div>
      {clamped && (
        <button type="button" className="uw-chat-user-detail" onClick={() => setDetailOpen(true)}>
          查看详情
        </button>
      )}
      <Modal
        open={detailOpen}
        title="消息详情"
        width={560}
        onCancel={() => setDetailOpen(false)}
        footer={<Button onClick={() => setDetailOpen(false)}>关闭</Button>}
      >
        <div className="uw-chat-user-detail-body">
          <XMarkdown {...markdownConfig} content={text} streaming={markdownStreaming(false)} />
        </div>
      </Modal>
    </div>
  );
}

/** 用户消息附件条：挂 Bubble header 槽（气泡背景之外）贴右对齐（七轮反馈 F6）。
 *  附件块取自消息投影里的 attachment 块，动作与输入区同一 preview 桥。 */
export function UserAttachmentStrip({ item, attachmentActions }: {
  item: ChatItem;
  attachmentActions?: MessageAttachmentActions;
}) {
  const attachments = item.blocks.filter((block) => block.type === "attachment");
  if (attachments.length === 0 || attachmentActions === undefined) return null;
  return (
    <div className="uw-chat-user-attachments">
      <MessageAttachmentList
        attachments={attachmentViewsOf(attachments)}
        actions={attachmentActions}
      />
    </div>
  );
}

/** 气泡外操作行：时间戳＋复制/重新编辑 icon；仅最新一条用户消息提供「重新编辑」。
 * 默认隐藏，hover/键盘焦点显现；复制失败短暂提示。 */
export function UserMessageActions({ item, time = "", editable = true, onAction }: {
  item: ChatItem;
  time?: string;
  editable?: boolean;
  onAction?: (action: UserMessageAction, item: ChatItem) => void;
}) {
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
      navigator.clipboard.writeText(textOf(item.blocks)).then(() => done(true), () => done(false));
      return;
    }
    done(false);
  };
  return (
    <div className="uw-chat-user-actions">
      {time !== "" && <span className="uw-chat-user-time">{time}</span>}
      <button type="button" className="uw-chat-user-action" title="复制" aria-label="复制" onClick={copyText}>
        <CopyOutlined />
      </button>
      {editable && (
        <button type="button" className="uw-chat-user-action" title="重新编辑" aria-label="重新编辑"
          disabled={editLocked} onClick={() => onAction?.("edit", item)}>
          <EditOutlined />
        </button>
      )}
      {copyFailed && (
        <Typography.Text type="secondary" role="status" className="uw-chat-copy-failed">
          复制失败，请重试
        </Typography.Text>
      )}
    </div>
  );
}

export interface AssistantExtras {
  lifecycle: string;
  /** 发送受理后 5 秒未开轮的可见阶段（裁定 7）。 */
  pendingStage?: "queued" | "preparing" | "thinking";
  /** 净执行时长（五轮反馈）：轮读权威基线＋当前段起点（live tick 在 StepGroup 内合成）。 */
  workedMs?: number;
  segmentStartedAt?: string | null;
}

/** 助手消息：回合头（头像＋名称常显＋终态链级头）＋过程区（过程组/回执行/叙事）＋终态弱文字。

折叠态只留回合头＋链外最终回复（末组之后的 text 游程）＋终态弱文字/notice；失败轮无正文时
以终态弱文字如实承载，不虚构答复。忙态不出链级头、链体恒展开，消息末位出「正在思考…」状态行。
段级开合由显式记录承载（用户显式优先，不被后续帧/running 变化覆盖）。
``attachmentActions`` 供 flat 位附件块渲染（五轮反馈：附件分支不再落空 UnsupportedBlockView）。
*/
export function AssistantMessageView({ item, extras, attachmentActions, terminalActions }: {
  item: ChatItem;
  extras?: AssistantExtras;
  attachmentActions?: MessageAttachmentActions;
  terminalActions?: TerminalActions;
}) {
  const running = ACTIVE_LIFECYCLES.has(item.lifecycle) || extras?.lifecycle === "running";
  const hasTerminalBlock = item.blocks.some((block) => block.type === "terminal");
  const terminalFromMessage = !hasTerminalBlock && item.terminal !== undefined
    ? terminalUserText(item.lifecycle, item.terminal.stop_reason)
    : "";
  const terminalProviderError = !hasTerminalBlock && item.lifecycle === "error"
    ? item.terminal?.provider_error
    : undefined;
  // 活跃 lifecycle 且尚无可见块（发送后占位期）：三点脉冲即时反馈（Item 4，2026-12-01 整改轮）
  const showTyping = running && item.blocks.length === 0;
  const pendingStage = extras?.pendingStage;
  const pendingStageText = pendingStage === "queued" ? "排队中…"
    : pendingStage === "preparing" ? "准备工具与连接器…"
      : pendingStage === "thinking" ? "思考中…" : "";
  const segments = deriveRounds(item.blocks);
  // 末组下标（尾组）：组头状态词与段级默认开合的判据
  let lastGroupIndex = -1;
  segments.forEach((segment, index) => {
    if (segment.kind === "group") lastGroupIndex = index;
  });
  // 链级折叠：忙态恒展开；终态默认收起（用户显式展开优先）
  const [chainOpen, setChainOpen] = useState(false);
  const chainVisible = running || chainOpen;
  // 段级开合：仅记录用户显式操作（键＝组 key），缺省按「忙态且末组展开、历史组收起」
  const [groupOpenState, setGroupOpenState] = useState<Record<string, boolean>>({});
  const toggleGroup = (key: string, next: boolean): void => {
    setGroupOpenState((prev) => ({ ...prev, [key]: next }));
  };
  return (
    <TerminalActionsContext.Provider value={terminalActions}>
    <div className="uw-chat-assistant-blocks" data-lifecycle={item.lifecycle} aria-busy={running}>
      <TurnHeader
        lifecycle={item.lifecycle}
        running={running}
        hasProcess={lastGroupIndex >= 0}
        open={chainVisible}
        onToggle={() => setChainOpen((prev) => !prev)}
        workedMs={extras?.workedMs}
        segmentStartedAt={extras?.segmentStartedAt ?? null}
      />
      {!running && !chainOpen && lastGroupIndex >= 0 && (
        <div className="uw-chat-chain-divider" aria-hidden="true" />
      )}
      {showTyping && pendingStageText !== "" ? (
        <span className="uw-chat-chain-status" role="status">{pendingStageText}</span>
      ) : showTyping && (
        <span className="uw-chat-typing" role="status" aria-label="正在生成回复">
          <span /><span /><span />
        </span>
      )}
      {segments.map((segment, index) => {
        if (segment.kind === "flat") {
          return (
            <div key={segment.block.id} className="uw-chat-block" data-block-type={segment.block.type}>
              <BlockView block={segment.block} attachmentActions={attachmentActions} />
            </div>
          );
        }
        if (segment.kind === "text") {
          // 中间叙事仅过程展开时可见；末组之后的 text 游程＝链外最终回复，常显
          if (!chainVisible && index <= lastGroupIndex) return null;
          const block = segment.block;
          if (block.type !== "text") return null;
          return (
            <div key={block.id} className="uw-chat-block" data-block-type="text">
              <TextBlockView markdown={block.markdown} streaming={block.stream_state === "streaming"} />
            </div>
          );
        }
        if (!chainVisible) return null;
        if (segment.kind === "hitl") {
          const kind = segment.block.type === "ask" ? "ask" : "permission";
          return <HitlReceipt key={segment.block.id ?? index} kind={kind} block={segment.block} />;
        }
        const isTail = index === lastGroupIndex;
        const status = groupStatusOf({
          busy: running,
          isTail,
          lifecycle: item.lifecycle,
          lastKind: segment.round.lastKind,
        });
        const open = groupOpenState[segment.round.key] ?? (running && isTail);
        return (
          <ProcessGroup
            key={segment.round.key}
            round={segment.round}
            status={status}
            open={open}
            onToggle={() => toggleGroup(segment.round.key, !open)}
          />
        );
      })}
      {terminalProviderError !== undefined && <ProviderErrorNotice error={terminalProviderError} />}
      {terminalProviderError === undefined && terminalFromMessage !== "" && (
        <Typography.Text type="secondary" className="uw-chat-terminal" role="status">
          {terminalFromMessage}
        </Typography.Text>
      )}
      {!hasTerminalBlock && terminalActions !== undefined
        && (terminalProviderError !== undefined || terminalFromMessage !== "")
        && <TerminalActionsRow actions={terminalActions} />}
      {running && !showTyping && (
        <span className="uw-chat-chain-status" role="status" aria-label="正在思考">
          <span className="uw-chat-turn-dot is-running" aria-hidden="true" />
          <span>正在思考…</span>
        </span>
      )}
    </div>
    </TerminalActionsContext.Provider>
  );
}

export function SystemBubbleView({ item }: { item: ChatItem }) {
  return (
    <Bubble variant="borderless" content={<ItemBlocks blocks={item.blocks} />} />
  );
}

/** 终态口径（供 Chat.tsx 折叠规则/轮询判定共用）。 */
export function isTerminalLifecycle(lifecycle: string): boolean {
  return ["completed", "interrupted", "stopped", "error", "admission_rejected"].includes(lifecycle);
}
