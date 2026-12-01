import { useRef, type KeyboardEvent } from "react";
import { Sender } from "@ant-design/x";
import { Button, Typography } from "antd";
import { ArrowUpOutlined, PaperClipOutlined, StopOutlined } from "@ant-design/icons";
import { ModelPicker, type ModelPolicySpace } from "./ModelPicker";
import { PermissionModePicker } from "./PermissionModePicker";
import { WorkspacePicker, type PickerSpace } from "./WorkspacePicker";
import { ComposerAttachments } from "../pages/chat/AttachmentList";
import type { AttachmentView } from "../api";
import type { ModelRow } from "../api";
import type { PermissionMode } from "../pages/chat/UWorkChatProvider";
import "./chat-composer.css";

export type ComposerSpace = ModelPolicySpace;

export interface ChatComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onInterrupt: () => void;
  models: ModelRow[];
  modelId: string | null;
  onModelChange: (modelId: string) => void;
  spaces: PickerSpace[];
  spaceId: string | null;
  onSpaceChange: (spaceId: string | null) => void;
  onSpacesChanged: () => void;
  spacesLoading?: boolean;
  spacesLoadError?: boolean;
  onSpacesRetry?: () => void;
  spaceLocked: boolean;
  running: boolean;
  awaitingConfirmation: boolean;
  /** 等待名额：与运行/等待权限一样保留停止，另给重试入口（§17）。 */
  waitingAdmission?: boolean;
  admissionRetry?: () => void;
  /** 编辑用户消息：输入区 edit 模式＋覆盖提示＋取消恢复（§17/§18）。 */
  editingHint?: string | null;
  onCancelEdit?: () => void;
  /** 附件清单（安全元数据；添加入口在卡内工具行左组，2026-12-01 整改轮）。 */
  attachments?: AttachmentView[];
  /** 添加附件（main dialog 多选；卡内左组图标入口）。 */
  onAttachmentPick?: () => void;
  onAttachmentRemove?: (attachmentId: string) => void;
  /** 权限档选择器（卡内左组；运行中/等待确认置灰，§17 界面登记）。 */
  permissionMode: PermissionMode;
  onPermissionModeChange: (mode: PermissionMode) => void;
  modelSwitching?: boolean;
  catalogUnavailable?: boolean;
  loading?: boolean;
  policySpace?: ComposerSpace;
  onManageModels?: () => void;
}

export function ChatComposer(props: ChatComposerProps) {
  const { value, onChange, onSubmit, onInterrupt, models, modelId, onModelChange,
    spaces, spaceId, onSpaceChange, onSpacesChanged, spacesLoading = false,
    spacesLoadError = false, onSpacesRetry, spaceLocked, running, awaitingConfirmation,
    waitingAdmission = false, admissionRetry, editingHint = null, onCancelEdit,
    attachments = [], onAttachmentPick, onAttachmentRemove,
    permissionMode, onPermissionModeChange,
    modelSwitching = false, catalogUnavailable = false, loading = false,
    policySpace, onManageModels } = props;
  const composing = useRef(false);
  const busy = running || awaitingConfirmation || waitingAdmission;
  const canSend = value.trim() !== "" && !busy && !loading && !catalogUnavailable && modelId !== null && models.some((model) => model.model_id === modelId && model.is_available);
  // 官方 submitType="enter"＋onKeyDown 只做 canSend 守卫（§18）；AntD X 2.10 在 suffix=false
  // 时不再更新内部提交状态，Enter 仍由工具条外交接。
  const handleKeyDown = (event: KeyboardEvent<Element>) => {
    if (event.key !== "Enter") return;
    if (composing.current || event.nativeEvent.isComposing) return false;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    if (canSend) onSubmit(value);
    return false;
  };
  return (
    <div className="uw-chat-composer" data-chat-composer data-chat-dropzone>
      <div className="uw-composer-shell"
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}>
        {editingHint !== null && (
          <div className="uw-composer-edit-hint" role="status">
            <Typography.Text type="warning">{editingHint}</Typography.Text>
            {onCancelEdit !== undefined && (
              <Button size="small" type="text" onClick={onCancelEdit}>取消编辑</Button>
            )}
          </div>
        )}
        {(catalogUnavailable || models.length === 0) && !loading && (
          <Typography.Text type="secondary" className="uw-composer-inline-notice">
            {catalogUnavailable ? "模型目录暂不可达，请检查网络后重试。" : "暂无可用模型，暂时无法发送。"}
          </Typography.Text>
        )}
        {(running || awaitingConfirmation || waitingAdmission) && (
          <div className="uw-composer-status">
            <Typography.Text type={awaitingConfirmation || waitingAdmission ? "warning" : "secondary"}>
              {awaitingConfirmation ? "等待工具确认" : waitingAdmission ? "等待可用名额，恢复后继续本轮" : "正在生成回复"}
            </Typography.Text>
            {waitingAdmission && admissionRetry !== undefined && (
              <Button size="small" onClick={admissionRetry}>重试</Button>
            )}
          </div>
        )}
        <Sender
          value={value}
          onChange={onChange}
          onSubmit={(text) => { if (canSend && !composing.current) onSubmit(text); }}
          onKeyDown={handleKeyDown}
          loading={running}
          submitType="enter"
          suffix={false}
          autoSize={{ minRows: 3, maxRows: 6 }}
          placeholder="输入问题或任务"
          aria-label="输入问题或任务"
        />
        {attachments.length > 0 && (
          <div className="uw-composer-attachments">
            <ComposerAttachments
              attachments={attachments}
              disabled={busy}
              onRemove={onAttachmentRemove ?? (() => {})}
            />
          </div>
        )}
        <div className="uw-composer-toolbar">
          <div className="uw-composer-tools-left">
            {onAttachmentPick !== undefined && (
              <Button size="small" type="text" className="uw-attachment-add" aria-label="添加附件"
                icon={<PaperClipOutlined />} disabled={busy} onClick={onAttachmentPick} />
            )}
            <PermissionModePicker
              value={permissionMode}
              onChange={onPermissionModeChange}
              disabled={busy}
            />
          </div>
          <div className="uw-composer-actions">
            <ModelPicker models={models} value={modelId} onChange={onModelChange}
              disabled={busy || modelSwitching} loading={loading}
              catalogUnavailable={catalogUnavailable} space={policySpace} onManage={onManageModels} />
            {busy ? (
              <Button className="uw-composer-send is-round" icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt} />
            ) : (
              <Button type="primary" className="uw-composer-send is-round" icon={<ArrowUpOutlined />}
                aria-label="发送" disabled={!canSend} onClick={() => onSubmit(value)} />
            )}
          </div>
        </div>
      </div>
      <div className="uw-composer-below">
        <WorkspacePicker
          spaces={spaces}
          value={spaceId}
          onChange={onSpaceChange}
          onRenamed={onSpacesChanged}
          onCreated={onSpacesChanged}
          disabled={spaceLocked}
          loading={spacesLoading}
          loadError={spacesLoadError}
          onRetry={onSpacesRetry}
        />
      </div>
    </div>
  );
}
