/** 气泡块编排（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5.3/§12.4/§17）。

- 执行链按段聚合（2026-12-02 七轮反馈，deriveRounds）：连续 thinking/tool 游程＝过程组
  （组头＝状态词＋计数副串、组内「深度思考」行），叙事夹间常显，回合头仅终态在位（状态词·耗时）；
  不再使用 Think/ThoughtChain；
- 结束说明＝气泡内弱化文字：仅在轮真实终止且没有模型最终正文时给出，并明确标注
  「系统结束说明」，不冒充模型回复、不隐藏已有输出、不追加模型调用；
- 活动指示只在消息末尾一处：首帧前无可见内容经官方 Bubble loading＋loadingRender，有内容后在内容外下方（AssistantFooter，W7b/W9）；
- 用户消息操作仅复制/重新编辑（icon 按钮，hover/焦点显现）；
- 助手 text 块经 XMarkdown 渲染，安全配置（escapeRawHtml/链接门/图片屏蔽）统一来自 markdownConfig（Task 13）；
  用户正文例外＝纯文本（七轮反馈 R5），不走 markdown。
*/

import { memo, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Bubble } from "@ant-design/x";
import { Button, Modal, Tooltip, Typography } from "antd";
import { CopyOutlined, EditOutlined } from "@ant-design/icons";
import { XMarkdown } from "@ant-design/x-markdown";
import { markdownConfig, markdownStreaming } from "../markdownConfig";
import { providerErrorSuggestion } from "../model";
import type { ProviderError } from "../../../../../shared/chat-capabilities";
import type { ChatBlock, ChatItem, UserMessageAction } from "../model";
import { deriveRounds } from "../UWorkChatProvider";
import { groupStatusOf, HitlReceipt, ProcessGroup, SubAgentCard, TurnHeader } from "./ProcessBlocks";
import { MessageAttachmentList } from "../AttachmentList";
import type { MessageAttachmentActions } from "../AttachmentList";
import type { AttachmentView } from "../../../api";
import { CapabilityChip } from "../../../components/CapabilityChip";
import { EditGateContext, isTerminalLifecycle } from "./chatGate";
import { ActivityIndicator, AssistantFooter, modelBodyTextOf, runningOf, systemEndOf } from "./AssistantFooter";
import type { AssistantExtras } from "./AssistantFooter";
export { ActivityIndicator, AssistantFooter, runningOf };
export type { AssistantExtras };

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

/** 气泡 footer 的终态核对入口（按消息保留；重试/编辑已迁至发送框上方提示条，关闭后由气泡结论行内联承接）。 */
export type TerminalCheckActions = Pick<TerminalActions, "onReconcile" | "onRecheck">;

/** 气泡结论行尾的内联文字动作（提示条关闭后的重试/编辑替代入口）。 */
export interface InlineAction {
  label: string;
  onClick: () => void;
}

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

/**
 * 供应商错误技术详情（client-ui §4；2026-12-15 提示条整改）：建议行（可选）＋公开原文＋业务码＋复制诊断。
 * 发送框上方提示条的展开区与气泡结论行的就地展开共用同一份渲染；原文以纯文本呈现，不转可点击链接。
 */
export function ProviderErrorDetails({ error, includeSuggestion = false }: {
  error: ProviderError;
  includeSuggestion?: boolean;
}) {
  const [copyState, setCopyState] = useState<"idle" | "done" | "failed">("idle");
  const diagnostic = [
    error.provider_code !== "" ? `业务码 ${error.provider_code}` : "",
    error.detail,
  ].filter((line) => line !== "").join("\n");
  const copy = (): void => {
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      navigator.clipboard.writeText(diagnostic).then(() => setCopyState("done"), () => setCopyState("failed"));
      return;
    }
    setCopyState("failed");
  };
  return (
    <div className="uw-chat-provider-details" data-error-type={error.error_type}>
      {includeSuggestion && (
        <Typography.Text type="secondary" className="uw-chat-provider-details-suggestion">
          {providerErrorSuggestion(error.suggestion)}
        </Typography.Text>
      )}
      {error.detail !== "" && (
        <Typography.Text type="secondary" className="uw-chat-provider-details-raw">
          {error.detail}
        </Typography.Text>
      )}
      {diagnostic !== "" && (
        <div className="uw-chat-provider-details-foot">
          {error.provider_code !== "" && (
            <Typography.Text type="secondary" className="uw-chat-provider-details-code">
              业务码 {error.provider_code}
            </Typography.Text>
          )}
          <button type="button" className="uw-chat-inline-action" onClick={copy}>
            {copyState === "done" ? "已复制" : copyState === "failed" ? "复制失败" : "复制诊断信息"}
          </button>
        </div>
      )}
    </div>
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

export { EditGateContext, isTerminalLifecycle };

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
    <div className="uw-chat-user-blocks" data-user-anchor={item.message_id}>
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
      <Tooltip title="复制" trigger={["hover", "focus"]}>
        <button type="button" className="uw-chat-user-action" aria-label="复制" onClick={copyText}>
          <CopyOutlined />
        </button>
      </Tooltip>
      {editable && (
        <Tooltip title="重新编辑" trigger={["hover", "focus"]}>
          <span className="uw-chat-action-tip">
            <button type="button" className="uw-chat-user-action" aria-label="重新编辑"
              disabled={editLocked} onClick={() => onAction?.("edit", item)}>
              <EditOutlined />
            </button>
          </span>
        </Tooltip>
      )}
      {copyFailed && (
        <Typography.Text type="secondary" role="status" className="uw-chat-copy-failed">
          复制失败，请重试
        </Typography.Text>
      )}
    </div>
  );
}

/** 浅比较（React.memo 比较器）：item/extras 是每次新建的扁平对象，字段与引用全等即视为未变。 */
function shallowEqual<T extends object>(a: T | undefined, b: T | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  const keys = Object.keys(a) as Array<keyof T>;
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.is(a[key], b[key]));
}

/** 助手消息：回合头（不设头像与名称，仅终态状态行：状态词·耗时）＋过程区（过程组/回执行/叙事）＋系统结束说明。

折叠态只留回合头＋链外最终回复与回执（末组之后的段）；轮真实终止且没有模型最终正文时，
在内容末尾给出明确标注「系统结束说明」的收束（原因＋结束时间），不冒充模型回复、不隐藏已有输出。
活动指示仅在消息末尾一处：首帧前无内容经官方 Bubble loading 槽，有内容后在内容外下方 footer 行内；
内容内不另出状态行（回合头忙态不渲染）。
段级开合由显式记录承载（用户显式优先，不被后续帧/running 变化覆盖）。
``attachmentActions`` 供 flat 位附件块渲染（五轮反馈：附件分支不再落空 UnsupportedBlockView）。
*/
export const AssistantMessageView = memo(function AssistantMessageView({ item, extras, attachmentActions, inlineActions, embedded = false }: {
  item: ChatItem;
  extras?: AssistantExtras;
  attachmentActions?: MessageAttachmentActions;
  /** 提示条关闭后由气泡结论行尾内联承接的终态动作（仅最新待处理终态传入）。 */
  inlineActions?: InlineAction[];
  /** 右栏子 Agent 详情内嵌渲染：不出回合头状态行、过程链默认展开（成员头部已承载身份与状态）。 */
  embedded?: boolean;
}) {
  const running = runningOf(item, extras);
  const terminalProviderError = item.lifecycle === "error" ? item.terminal?.provider_error : undefined;
  const hasModelBody = modelBodyTextOf(item.blocks) !== "";
  // 等待回答/确认/名额是等待：链内行静态呈现，组头用等待词，不混作运行
  const waiting = item.lifecycle === "awaiting_permission"
    || item.lifecycle === "awaiting_external_result"
    || item.lifecycle === "waiting_admission";
  const segments = useMemo(() => deriveRounds(item.blocks), [item.blocks]);
  // 末组下标（尾组）：组头状态词与段级默认开合的判据
  let lastGroupIndex = -1;
  // 末链段下标：过程组、已决回执、子 Agent 卡片段同属整链；末链段之后的正文＝链外最终回复
  let lastChainIndex = -1;
  segments.forEach((segment, index) => {
    if (segment.kind === "group") lastGroupIndex = index;
    if (segment.kind === "group" || segment.kind === "hitl" || segment.kind === "subagent") {
      lastChainIndex = index;
    }
  });
  // 链存在判定含卡片/回执（仅卡片回合也可整链收起）；仅文本不算链
  const hasProcess = lastChainIndex >= 0;
  // 链级折叠：忙态恒展开；终态默认收起（用户显式展开优先）；内嵌成员视图默认展开过程链
  const [chainOpen, setChainOpen] = useState(embedded);
  const chainVisible = embedded || running || chainOpen;
  // 段级开合：按**步骤块 ID** 记录用户显式意图（键不受 deriveRounds 切段影响），
  // 组内任一步骤有显式记录即以之为准——挂起卡变已决触发切段后，新尾组不会把
  // 用户已折叠的步骤重新自动展开（§5.3「后续结果更新不抢用户显式折叠」）。
  const [stepOpenState, setStepOpenState] = useState<Record<string, boolean>>({});
  const toggleGroup = (steps: ReadonlyArray<{ block: { id?: string } }>, next: boolean): void => {
    setStepOpenState((prev) => {
      const value = { ...prev };
      for (const step of steps) {
        const id = String(step.block.id ?? "");
        if (id !== "") value[id] = next;
      }
      return value;
    });
  };
  // 系统结束说明：仅轮真实终止且无模型最终正文时给出（原因＋结束时间），不冒充模型回复
  const systemEnd = systemEndOf(item, extras);
  const [detailOpen, setDetailOpen] = useState(false);
  const editLocked = useContext(EditGateContext);
  return (
    <div className="uw-chat-assistant-blocks" data-lifecycle={item.lifecycle} aria-busy={running}
      data-embedded={embedded ? "true" : undefined}>
      {!embedded && (
        <TurnHeader
          lifecycle={item.lifecycle}
          running={running}
          hasProcess={hasProcess}
          open={chainVisible}
          onToggle={() => setChainOpen((prev) => !prev)}
          workedMs={extras?.workedMs}
        />
      )}
      {!embedded && !running && !chainOpen && hasProcess && (
        <div className="uw-chat-chain-divider" aria-hidden="true" />
      )}
      {segments.map((segment, index) => {
        if (segment.kind === "flat") {
          return (
            <div key={segment.block.id} className="uw-chat-block" data-block-type={segment.block.type}>
              <BlockView block={segment.block} attachmentActions={attachmentActions} />
            </div>
          );
        }
        if (!chainVisible) {
          // 整链收起：过程组、回执与子 Agent 卡片一律收起（不论是否在最后一组之后/末组下标 -1）；
          // 链内中间叙事隐藏，末链段之后的最终正文仍可见
          if (segment.kind === "group" || segment.kind === "hitl" || segment.kind === "subagent") return null;
          if (segment.kind === "text" && index < lastChainIndex) return null;
        }
        if (segment.kind === "text") {
          const block = segment.block;
          if (block.type !== "text") return null;
          return (
            <div key={block.id} className="uw-chat-block" data-block-type="text">
              <TextBlockView markdown={block.markdown} streaming={block.stream_state === "streaming"} />
            </div>
          );
        }
        if (segment.kind === "hitl") {
          const kind = segment.block.type === "ask" ? "ask" : "permission";
          return <HitlReceipt key={segment.block.id ?? index} kind={kind} block={segment.block} />;
        }
        if (segment.kind === "subagent") {
          const block = segment.block;
          if (block.type !== "tool") return null;
          return (
            <div
              key={`subagent_${String(block.id ?? index)}`}
              className="uw-chat-block"
              data-block-type="subagent"
            >
              <SubAgentCard block={block} settled={isTerminalLifecycle(item.lifecycle)} />
            </div>
          );
        }
        const isTail = index === lastGroupIndex;
        const status = groupStatusOf({
          busy: running,
          isTail,
          lifecycle: item.lifecycle,
          lastKind: segment.round.lastKind,
          waiting,
        });
        const explicit = segment.round.steps
          .map((step) => stepOpenState[String(step.block.id ?? "")])
          .find((value) => value !== undefined);
        const open = explicit ?? (running && isTail);
        return (
          <ProcessGroup
            key={segment.round.key}
            round={segment.round}
            status={status}
            open={open}
            onToggle={() => toggleGroup(segment.round.steps, !open)}
            active={running && isTail}
            settled={isTerminalLifecycle(item.lifecycle)}
            waiting={waiting}
            failed={item.lifecycle === "error" || item.lifecycle === "admission_rejected"}
          />
        );
      })}
      {systemEnd !== null && (
        <div className="uw-chat-end-notice" role="status" data-system-end="true">
          <span className="uw-chat-end-notice-line">
            <Typography.Text
              type={item.lifecycle === "error" || item.lifecycle === "admission_rejected" ? "danger" : "secondary"}
              className="uw-chat-end-notice-reason"
            >
              {systemEnd.reason !== "" ? systemEnd.reason : "本轮已结束，未产生模型回复正文。"}
            </Typography.Text>
            <Typography.Text type="secondary" className="uw-chat-end-notice-time">
              {systemEnd.time === null ? "· 结束时间未记录" : `· 结束于 ${systemEnd.time.text}`}
            </Typography.Text>
            {terminalProviderError !== undefined && (
              <button
                type="button"
                className="uw-chat-inline-action"
                aria-expanded={detailOpen}
                onClick={() => setDetailOpen((prev) => !prev)}
              >
                {detailOpen ? "收起详情" : "详情"}
              </button>
            )}
            {(inlineActions ?? []).map((action) => (
              <button
                key={action.label}
                type="button"
                className="uw-chat-inline-action"
                disabled={editLocked}
                onClick={action.onClick}
              >
                {action.label}
              </button>
            ))}
          </span>
          {terminalProviderError !== undefined && detailOpen && (
            <ProviderErrorDetails error={terminalProviderError} includeSuggestion />
          )}
        </div>
      )}
    </div>
  );
}, (prev, next) => (
  shallowEqual(prev.item, next.item)
  && shallowEqual(prev.extras, next.extras)
  && prev.attachmentActions === next.attachmentActions
  && prev.inlineActions === next.inlineActions
  && (prev.embedded ?? false) === (next.embedded ?? false)
));

export function SystemBubbleView({ item }: { item: ChatItem }) {
  return (
    <Bubble variant="borderless" content={<ItemBlocks blocks={item.blocks} />} />
  );
}
