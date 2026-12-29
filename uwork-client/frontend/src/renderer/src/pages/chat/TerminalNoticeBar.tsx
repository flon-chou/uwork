/** 发送框上方待处理终态提示条（2026-12-15 提示条整改；设计 client-ui §5）。

- 仅承接最新待处理终态（失败、未获准入、发送结果待核对、准入待核对），同一时间只显示一条；
- 标题/说明取稳定映射真源（providerErrorTitle / chatSendMessage / errorCodeMessage），模型不可用四类
  经 copy/errors 单一归类统一主文案；供应商公开原文与业务码只进「展开详情」；
- 未开轮失败（占位无 reply_id）不渲染助手气泡，原因由提示条主标题承接；
- 关闭后动作由气泡结论行内联承接（ChatView 注入），不回到消息 footer。
*/

import { useState } from "react";
import { Button, Typography } from "antd";
import { CloseOutlined, ExclamationCircleOutlined, InfoCircleOutlined } from "@ant-design/icons";
import {
  MODEL_UNAVAILABLE_MESSAGE, chatSendMessage, errorCodeMessage, modelUnavailableKindOf,
} from "../../copy/errors";
import { ProviderErrorDetails } from "./blocks/Blocks";
import { providerErrorSuggestion, providerErrorTitle } from "./model";
import type { ProviderError } from "../../../../shared/chat-capabilities";
import type { PendingTerminal } from "./pendingTerminal";

/** 积分/额度类业务码：提示条额外给「查看额度」跳计费页入口。 */
const BILLING_CODES = new Set(["BILLING_INSUFFICIENT_CREDIT", "BILLING_QUOTA_EXCEEDED"]);

export interface TerminalNoticeModel {
  tone: "error" | "warning" | "info";
  title: string;
  description: string;
  providerError?: ProviderError;
  /** 积分/额度类：给「查看额度」跳计费页入口。 */
  billing: boolean;
}

/** 待处理终态 → 提示条文案模型（纯函数，便于用例直测）。
 * 说明行只给气泡结论之外的新信息（供应商建议 / 积分不足短句），不重复气泡里已有的结论句。 */
export function terminalNoticeOf(pending: PendingTerminal): TerminalNoticeModel {
  if (pending.kind === "result_unknown") {
    return {
      tone: "info",
      title: "发送结果未知",
      description: "",
      billing: false,
    };
  }
  if (pending.kind === "admission_unknown") {
    return {
      tone: "info",
      title: "准入暂未确认",
      description: "",
      billing: false,
    };
  }
  const item = pending.item;
  const providerError = item.lifecycle === "error" ? item.terminal?.provider_error : undefined;
  const stopReason = item.terminal?.stop_reason ?? "";
  if (providerError !== undefined) {
    const kind = modelUnavailableKindOf({ code: stopReason, providerError });
    const billing = BILLING_CODES.has(stopReason)
      || BILLING_CODES.has(providerError.provider_code) || kind === "billing";
    return {
      tone: providerError.error_type === "rate_limit" ? "warning" : "error",
      title: providerErrorTitle(providerError),
      description: kind === null ? providerErrorSuggestion(providerError.suggestion) : "",
      providerError,
      billing,
    };
  }
  const kind = modelUnavailableKindOf({ code: stopReason });
  const billing = BILLING_CODES.has(stopReason) || kind === "billing";
  if (kind !== null) {
    return {
      tone: billing ? "warning" : "error",
      title: MODEL_UNAVAILABLE_MESSAGE,
      description: billing ? errorCodeMessage(stopReason) ?? "" : "",
      billing,
    };
  }
  if (item.reply_id === undefined) {
    // 未开轮失败（发送占位无 reply_id）：原因由提示条主文案承接，气泡不渲染
    return {
      tone: "error",
      title: chatSendMessage({ code: stopReason, detail: item.terminal?.detail }),
      description: "",
      billing,
    };
  }
  return {
    tone: billing ? "warning" : "error",
    title: item.lifecycle === "admission_rejected" ? "本轮未获准入" : "本轮失败",
    description: (billing || item.lifecycle === "admission_rejected")
      ? errorCodeMessage(stopReason) ?? ""
      : "",
    billing,
  };
}

export interface TerminalNoticeBarProps {
  pending: PendingTerminal;
  editLocked?: boolean;
  onRetry?: () => void;
  onEdit?: () => void;
  onReconcile?: () => void;
  onRecheck?: () => void;
  onOpenBilling?: () => void;
  onDismiss: () => void;
}

export function TerminalNoticeBar({
  pending, editLocked = false, onRetry, onEdit, onReconcile, onRecheck, onOpenBilling, onDismiss,
}: TerminalNoticeBarProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const notice = terminalNoticeOf(pending);
  const Icon = notice.tone === "info" ? InfoCircleOutlined : ExclamationCircleOutlined;
  const actions = (() => {
    if (pending.kind === "result_unknown") {
      return onReconcile === undefined ? null : (
        <Button type="primary" size="small" disabled={editLocked} onClick={onReconcile}>核对</Button>
      );
    }
    if (pending.kind === "admission_unknown") {
      return onRecheck === undefined ? null : (
        <Button type="primary" size="small" disabled={editLocked} onClick={onRecheck}>重新核对</Button>
      );
    }
    return (
      <>
        {notice.billing && onOpenBilling !== undefined && (
          <Button size="small" onClick={onOpenBilling}>查看额度</Button>
        )}
        {onEdit !== undefined && (
          <Button size="small" disabled={editLocked} onClick={onEdit}>编辑后重发</Button>
        )}
        {onRetry !== undefined && (
          <Button type="primary" size="small" disabled={editLocked} onClick={onRetry}>重试</Button>
        )}
      </>
    );
  })();
  return (
    <section
      className="uw-chat-terminal-notice"
      data-tone={notice.tone}
      data-kind={pending.kind}
      aria-label="待处理提示"
    >
      <div className="uw-chat-terminal-notice-head">
        <span className="uw-chat-terminal-notice-icon" aria-hidden="true"><Icon /></span>
        <Typography.Text strong className="uw-chat-terminal-notice-title">{notice.title}</Typography.Text>
        {notice.providerError !== undefined && (
          <button
            type="button"
            className="uw-chat-inline-action"
            aria-expanded={detailOpen}
            onClick={() => setDetailOpen((prev) => !prev)}
          >
            {detailOpen ? "收起详情" : "展开详情"}
          </button>
        )}
        <Button
          type="text"
          size="small"
          className="uw-chat-terminal-notice-close"
          aria-label="关闭提示"
          icon={<CloseOutlined />}
          onClick={onDismiss}
        />
      </div>
      <div className="uw-chat-terminal-notice-body">
        {notice.description !== "" && (
          <Typography.Text type="secondary" className="uw-chat-terminal-notice-description">
            {notice.description}
          </Typography.Text>
        )}
        {notice.providerError !== undefined && detailOpen && (
          <ProviderErrorDetails error={notice.providerError} />
        )}
        {actions !== null && <div className="uw-chat-terminal-notice-actions">{actions}</div>}
      </div>
    </section>
  );
}
