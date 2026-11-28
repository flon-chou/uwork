import { useState } from "react";
import { Button, Select } from "antd";
import { ModelRatioHover } from "./ModelRatioHover";
import type { AuthCallResult, ModelRow } from "../api";
import { errorMessage } from "../copy/errors";

export interface ModelPolicySpace {
  id: string;
  name: string;
  owner_type?: string;
  owner_id?: string;
  allowed_model_ids?: string[] | null;
}

export interface ModelPickerProps {
  models: ModelRow[];
  value: string | null;
  onChange: (modelId: string) => void;
  disabled?: boolean;
  catalogUnavailable?: boolean;
  loading?: boolean;
}

export function applySpaceModelPolicy(
  models: ModelRow[],
  space?: ModelPolicySpace,
): ModelRow[] {
  const inOrganization = space?.owner_type === "organization";
  return models.map((model) => {
    if (inOrganization && model.source === "custom") {
      return { ...model, is_available: false, unavailable_reason: "组织空间不可用自定义模型" };
    }
    if (!inOrganization || space?.allowed_model_ids == null) return model;
    const allowed = new Set(space.allowed_model_ids);
    return allowed.has(model.model_id) || !model.is_available
      ? model
      : { ...model, is_available: false, unavailable_reason: "组织未授权" };
  });
}

export function resolveComposerModel(
  models: ModelRow[],
  lastModelId: string | null | undefined,
  space?: ModelPolicySpace,
): string | null {
  const usable = applySpaceModelPolicy(models, space).filter((model) => model.is_available);
  if (lastModelId != null && usable.some((model) => model.model_id === lastModelId)) {
    return lastModelId;
  }
  return usable[0]?.model_id ?? null;
}

export function modelSwitchPresentation(result: AuthCallResult): {
  kind: "success" | "conflict" | "invalid" | "error";
  message: string;
} {
  const status = typeof result.body.status === "string" ? result.body.status : "";
  if (status === "applied" || result.status === 200) {
    return { kind: "success", message: "切换成功，下一轮开始生效" };
  }
  if (status === "conflict" || result.status === 409) {
    return { kind: "conflict", message: "本轮不可切换，请结束后重试" };
  }
  if (status === "invalid" || result.status === 422) {
    return { kind: "invalid", message: "参数无效，切换未生效" };
  }
  return { kind: "error", message: errorMessage(result) };
}

export function ModelPicker({
  models, value, onChange, disabled, catalogUnavailable = false, loading = false,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  if (loading) {
    return <Button size="small" disabled className="uw-composer-model-empty">模型加载中…</Button>;
  }
  if (catalogUnavailable) {
    return (
      <Button size="small" disabled className="uw-composer-model-empty"
        title="模型目录暂不可达，请检查网络后重试">
        模型目录暂不可达
      </Button>
    );
  }
  const selectable = models.filter((model) => model.is_available);
  if (selectable.length === 0) {
    return (
      <Button size="small" disabled className="uw-composer-model-empty"
        title={catalogUnavailable ? "模型目录暂不可达，请检查网络后重试" : "平台尚未配置可用模型"}>
        暂无可用模型
      </Button>
    );
  }
  const options = selectable.map((model) => ({
    value: model.model_id,
    label: (
      <span className="uw-model-option">
        <span>{model.label || model.model_id}</span>
        <ModelRatioHover modelId={model.model_id} />
      </span>
    ),
  }));
  return (
    <Select
      aria-label="模型"
      size="small"
      value={value}
      options={options}
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
      onChange={(modelId: string) => onChange(modelId)}
      placeholder="选择模型"
      popupMatchSelectWidth={320}
    />
  );
}
