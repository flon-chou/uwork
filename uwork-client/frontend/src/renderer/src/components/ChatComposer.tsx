import { useRef } from "react";
import { Sender } from "@ant-design/x";
import { Button, Select, Tag, Typography } from "antd";
import { StopOutlined } from "@ant-design/icons";
import { ModelPicker, type ModelPolicySpace } from "./ModelPicker";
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
  spaces: ComposerSpace[];
  spaceId: string | null;
  onSpaceChange: (spaceId: string) => void;
  spaceLocked: boolean;
  running: boolean;
  awaitingConfirmation: boolean;
  modelSwitching?: boolean;
}

export function ChatComposer(props: ChatComposerProps) {
  const { value, onChange, onSubmit, onInterrupt, models, modelId, onModelChange,
    spaces, spaceId, onSpaceChange, spaceLocked, running, awaitingConfirmation,
    modelSwitching = false } = props;
  const composing = useRef(false);
  return (
    <div className="uw-chat-composer">
      <div className="uw-composer-shell"
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}>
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
          onSubmit={(text) => { if (!running && !composing.current) onSubmit(text); }}
          loading={running}
          autoSize={{ minRows: 3, maxRows: 6 }}
          placeholder="输入内容，Enter 发送"
        />
        <div className="uw-composer-toolbar">
          <Select
            aria-label="工作空间"
            size="small"
            value={spaceId}
            disabled={spaceLocked}
            onChange={onSpaceChange}
            options={[{ value: "", label: "默认空间" }, ...spaces.map((space) => ({
              value: space.id, label: space.name,
            }))]}
            title={spaceLocked ? "会话建立后不可更改工作空间" : undefined}
          />
          <div className="uw-composer-actions">
            <ModelPicker models={models} value={modelId} onChange={onModelChange}
              disabled={running || modelSwitching} />
            {running || awaitingConfirmation ? (
              <Button danger icon={<StopOutlined />} aria-label="打断当前轮" onClick={onInterrupt} />
            ) : (
              <Tag color="green">Enter 发送</Tag>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
