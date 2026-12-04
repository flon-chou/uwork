/** 附件列表（设计 §13；五轮反馈 header 化＋上传即同意整改纯卡化）。

- 输入区：官方 X FileCard.List 渲染待发送清单（Sender header 槽＝textarea 上方；
  removable icon＝卡右上角，`removable=!busy`），stale/denied 警示走 FileCard
  description；选择入口（添加附件按钮）仍在 ChatComposer 底部工具行左端，走
  main dialog（attachments.pick），路径不出 renderer。
- 消息区：官方 X FileCard 渲染消息附件块，恒纯卡；卡点击开右侧预览面板
  （onOpenPanel，只传 attachment_id）；stale/denied 仅弱警示文案，不提供移除/
  重选动作（2026-12-05 走查裁定：已发送消息不承载清单管理动作）；一切动作不传路径。
*/

import { FileCard } from "@ant-design/x";
import { Typography } from "antd";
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
  /** 卡点击：按 attachment_id 打开右侧预览面板（正文经 uwork-preview 协议，不进消息树）。 */
  onOpenPanel: (attachmentId: string) => void;
}

/** 消息区附件：恒 FileCard 纯卡（非 stale/denied 点击开面板）；stale/denied 仅弱警示。 */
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
        const plainCard = attachment.status !== "stale" && attachment.status !== "denied";
        return (
          <div key={attachment.attachment_id} className="uw-attachment-message-row"
            data-status={attachment.status}>
            <FileCard name={attachment.name} byte={attachment.size} size="small"
              onClick={plainCard
                ? () => actions.onOpenPanel(attachment.attachment_id)
                : undefined}
              description={statusNote !== undefined
                ? <Typography.Text type="warning">{statusNote}</Typography.Text>
                : undefined} />
          </div>
        );
      })}
    </div>
  );
}
