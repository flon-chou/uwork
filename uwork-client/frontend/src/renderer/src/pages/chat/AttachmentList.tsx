/** 附件列表（聊天窗口重设计 Task 12；计划 §14 Step4；设计 §13；五轮反馈 header 化＋纯卡预览）。

- 输入区：官方 X FileCard.List 渲染待发送清单（Sender header 槽＝textarea 上方；
  removable icon＝卡右上角，`removable=!busy`），stale/denied 警示走 FileCard
  description；选择入口（添加附件按钮）仍在 ChatComposer 底部工具行左端，走
  main dialog（attachments.pick），路径不出 renderer。
- 消息区：官方 X FileCard 渲染消息附件块；attached/ready/checking 态纯卡，
  卡点击走 preview 桥（onPreview，只传 attachment_id）；ask_required 提供
  允许添加/预览/系统打开 三动作；stale/denied 对应 移除/重选；一切动作只传
  attachment_id，不传路径。
*/

import { FileCard } from "@ant-design/x";
import { Button, Typography } from "antd";
import type { AttachmentView } from "../../api";

export interface ComposerAttachmentsProps {
  attachments: AttachmentView[];
  disabled?: boolean;
  onRemove: (attachmentId: string) => void;
}

/** 输入区清单：官方 FileCard.List（header 化，五轮反馈）；外置移除行废除。 */
export function ComposerAttachments({ attachments, disabled = false, onRemove }: ComposerAttachmentsProps) {
  if (attachments.length === 0) return null;
  return (
    <div className="uw-attachment-composer" data-chat-dropzone>
      <FileCard.List
        size="small"
        overflow="scrollX"
        removable={!disabled}
        onRemove={(item) => onRemove(String(item.id ?? ""))}
        items={attachments.map((attachment) => ({
          key: attachment.attachment_id,
          id: attachment.attachment_id,
          name: attachment.name,
          byte: attachment.size,
          description: attachment.status === "stale" || attachment.status === "denied"
            ? (
              <Typography.Text type="warning">
                {attachment.status === "stale" ? "附件已失效，请移除后重选" : "附件被策略拒绝，请移除"}
              </Typography.Text>
            )
            : undefined,
        }))}
      />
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

/** 纯卡态（无动作按钮；卡点击＝预览，五轮反馈纯卡语义）。 */
const PLAIN_CARD_STATUSES = new Set(["attached", "ready", "checking"]);

/** 消息区附件：FileCard＋按状态出动作（ask 三动作/stale 移除重选/denied 移除；纯卡点击预览）。 */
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
        const plainCard = PLAIN_CARD_STATUSES.has(attachment.status);
        return (
          <div key={attachment.attachment_id} className="uw-attachment-message-row"
            data-status={attachment.status}>
            <FileCard name={attachment.name} byte={attachment.size} size="small"
              onClick={plainCard
                ? () => actions.onPreview(attachment.attachment_id)
                : undefined}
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
