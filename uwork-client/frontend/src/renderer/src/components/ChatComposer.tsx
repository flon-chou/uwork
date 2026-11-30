import { useRef, type KeyboardEvent } from "react";
import { Sender } from "@ant-design/x";
import { Button, Typography } from "antd";
import { ArrowUpOutlined, StopOutlined } from "@ant-design/icons";
import { ModelPicker, type ModelPolicySpace } from "./ModelPicker";
import { ModelPriceHover } from "./ModelPriceHover";
import { WorkspacePicker, type PickerSpace } from "./WorkspacePicker";
import type { ModelRow } from "../api";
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
    modelSwitching = false, catalogUnavailable = false, loading = false,
    policySpace, onManageModels } = props;
  const composing = useRef(false);
  const busy = running || awaitingConfirmation;
  const selectedModel = models.find((model) => model.model_id === modelId);
  const showModelPrice = modelId !== null
    && !modelId.startsWith("custom:")
    && selectedModel?.source !== "custom";
  const canSend = value.trim() !== "" && !busy && !loading && !catalogUnavailable && modelId !== null && models.some((model) => model.model_id === modelId && model.is_available);
  // AntD X 2.10 在 suffix=false 时不再更新内部提交状态，Enter 由工具条外交接。
  const handleKeyDown = (event: KeyboardEvent<Element>) => {
    if (event.key !== "Enter") return;
    if (composing.current || event.nativeEvent.isComposing) return false;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    if (canSend) onSubmit(value);
    return false;
  };
  return (
    <div className="uw-chat-composer">
      <div className="uw-composer-shell"
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}>
        {(catalogUnavailable || models.length === 0) && !loading && (
          <Typography.Text type="secondary" className="uw-composer-inline-notice">
            {catalogUnavailable ? "模型目录暂不可达，请检查网络后重试。" : "暂无可用模型，暂时无法发送。"}
          </Typography.Text>
        )}
        {(running || awaitingConfirmation) && (
          <div className="uw-composer-status">
            <Typography.Text type={awaitingConfirmation ? "warning" : "secondary"}>
              {awaitingConfirmation ? "等待工具确认" : "正在生成回复"}
            </Typography.Text>
          </div>
        )}
        <Sender
          value={value}
          onChange={onChange}
          onSubmit={(text) => { if (canSend && !composing.current) onSubmit(text); }}
          onKeyDown={handleKeyDown}
          loading={running}
          suffix={false}
          autoSize={{ minRows: 3, maxRows: 6 }}
          placeholder="输入问题或任务"
          aria-label="输入问题或任务"
        />
        <div className="uw-composer-toolbar">
          <div className="uw-composer-actions">
            <ModelPicker models={models} value={modelId} onChange={onModelChange}
              disabled={running || modelSwitching} loading={loading}
              catalogUnavailable={catalogUnavailable} space={policySpace} onManage={onManageModels} />
            {/* 模型选择器行悬浮参考价（client-ui.md §5；US-CLI-45）。 */}
            {showModelPrice && <ModelPriceHover modelId={modelId!} testId={`price-hover-${modelId}`} />}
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
