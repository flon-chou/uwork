/** 附件列表（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §13；UI 修正轮 U-2 调整入口位置）。

- 输入区：AntD X Attachments 渲染待发送清单；选择入口（添加附件按钮）在 ChatComposer 底部
  工具行左端（与工作空间选择器同行），走 main dialog（attachments.pick），不走浏览器上传；
  路径不出 renderer。
- 消息区：官方 X FileCard 渲染消息附件块；ask_required 提供 允许添加/预览/系统打开 三动作；
  stale/denied 对应 移除/重选；一切动作只传 attachment_id，不传路径。
*/

import { Attachments, FileCard } from "@ant-design/x";
import { Button, Typography } from "antd";
import type { AttachmentView } from "../../api";

export interface ComposerAttachmentsProps {
  attachments: AttachmentView[];
  disabled?: boolean;
  onRemove: (attachmentId: string) => void;
}

/** 输入区清单：X Attachments items＋逐项移除（添加入口在底部工具行，U-2）。 */
export function ComposerAttachments({ attachments, disabled = false, onRemove }: ComposerAttachmentsProps) {
  const items = attachments.length > 0
    ? (
      <Attachments
        items={attachments.map((attachment) => ({
          uid: attachment.attachment_id,
          name: attachment.name,
          size: attachment.size,
          status: attachment.status === "stale" || attachment.status === "denied" ? "error" : "done",
          response: attachment.status === "stale"
            ? "附件已失效，请移除后重选"
            : attachment.status === "denied" ? "附件被策略拒绝，请移除" : undefined,
        }))}
        disabled
        overflow="scrollX"
      />
    )
    : null;
  return (
    <div className="uw-attachment-composer" data-chat-dropzone>
      {items}
      <div className="uw-attachment-composer-actions">
        {attachments.map((attachment) => (
          <Button key={attachment.attachment_id} size="small" type="text" className="uw-attachment-remove"
            aria-label={`移除 ${attachment.name}`} disabled={disabled}
            onClick={() => onRemove(attachment.attachment_id)}>移除</Button>
        ))}
      </div>
    </div>
  );
}

export interface MessageAttachmentActions {
  onConfirmAdd: (attachmentId: string) => void;
  onPreview: (attachmentId: string) => void;
  onSystemOpen: (attachmentId: string) => void;
  onRemove: (attachmentId: string) => void;
  /** stale 重选：重新走 main dialog 多选。 */
  onReselect: () => void;
}

/** 消息区附件：FileCard＋按状态出动作（ask 三动作/stale 移除重选/denied 移除）。 */
export function MessageAttachmentList({ attachments, actions }: {
  attachments: AttachmentView[];
  actions: MessageAttachmentActions;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="uw-attachment-messages">
      {attachments.map((attachment) => {
        const statusNote = attachment.status === "stale"
          ? "附件已失效"
          : attachment.status === "denied" ? "附件被策略拒绝" : undefined;
        return (
          <div key={attachment.attachment_id} className="uw-attachment-message-row"
            data-status={attachment.status}>
            <FileCard name={attachment.name} byte={attachment.size} size="small"
              description={statusNote !== undefined
                ? <Typography.Text type="warning">{statusNote}</Typography.Text>
                : undefined} />
            <div className="uw-attachment-message-actions">
              {attachment.status === "ask_required" && (
                <>
                  <Button size="small" aria-label={`允许添加 ${attachment.name}`}
                    onClick={() => actions.onConfirmAdd(attachment.attachment_id)}>允许添加</Button>
                  <Button size="small" aria-label={`预览 ${attachment.name}`}
                    onClick={() => actions.onPreview(attachment.attachment_id)}>预览</Button>
                  <Button size="small" aria-label={`系统打开 ${attachment.name}`}
                    onClick={() => actions.onSystemOpen(attachment.attachment_id)}>系统打开</Button>
                </>
              )}
              {(attachment.status === "stale" || attachment.status === "denied") && (
                <Button size="small" aria-label={`移除 ${attachment.name}`}
                  onClick={() => actions.onRemove(attachment.attachment_id)}>移除</Button>
              )}
              {attachment.status === "stale" && (
                <Button size="small" aria-label={`重选 ${attachment.name}`} onClick={actions.onReselect}>
                  重选
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
