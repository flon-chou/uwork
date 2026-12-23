import { useEffect, useRef, useState } from "react";
import { SettingOutlined } from "@ant-design/icons";
import { Button, Popover, Segmented, Tag } from "antd";
import { useNavigate } from "react-router";
import type { AuthCallResult, ModelRow } from "../api";
import { errorMessage } from "../copy/errors";
import { useByokProviders } from "../queries/customModels";
import { ModelIcon } from "./models/ModelIcon";
import { ModelPriceHover } from "./ModelPriceHover";
import { IconChevronDown } from "./ui/ChevronIcon";

const popupToBody = () => document.body;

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
  space?: ModelPolicySpace;
  onManage?: () => void;
}

type ModelTab = "platform" | "custom";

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

/** 向量模型不进入聊天模型选择器：平台行按 capabilities，自定义行按 purpose。 */
export function isEmbeddingModel(model: ModelRow): boolean {
  if (model.purpose === "embedding") return true;
  return Array.isArray(model.capabilities) && model.capabilities.includes("embedding");
}

/** 非对话模型（向量/重排）不进入聊天选择器、偏好、设置模型列表与组织授权。 */
export function isNonChatModel(model: ModelRow): boolean {
  if (isEmbeddingModel(model)) return true;
  return Array.isArray(model.capabilities) && model.capabilities.includes("rerank");
}

export function resolveComposerModel(
  models: ModelRow[],
  lastModelId: string | null | undefined,
  space?: ModelPolicySpace,
): string | null {
  const usable = applySpaceModelPolicy(models, space).filter(
    (model) => model.is_available && !isNonChatModel(model),
  );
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

export function splitModels(models: ModelRow[], space?: ModelPolicySpace) {
  const usable = applySpaceModelPolicy(models, space).filter(
    (model) => model.is_available && !isNonChatModel(model),
  );
  return {
    platform: usable.filter((model) => model.source !== "custom"),
    custom: usable.filter((model) => model.source === "custom"),
  };
}

export function ModelPicker({
  models,
  value,
  onChange,
  disabled,
  catalogUnavailable = false,
  loading = false,
  space,
  onManage,
}: ModelPickerProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [tab, setTab] = useState<ModelTab>(value?.startsWith("byok:") ? "custom" : "platform");
  useEffect(() => {
    if (value?.startsWith("byok:")) setTab("custom");
  }, [value]);
  const { platform, custom } = splitModels(models, space);
  const customAllowed = space?.owner_type !== "organization";
  const providers = useByokProviders(customAllowed && custom.length > 0);
  const iconUrlFor = (model: ModelRow) => model.icon_url
    ?? providers.data?.find((item) => item.provider === model.provider)?.icon_url;
  const activeTab: ModelTab = customAllowed ? tab : "platform";

  if (loading) {
    return <Button size="small" disabled className="uw-model-trigger">模型加载中…</Button>;
  }
  if (catalogUnavailable) {
    return (
      <Button
        size="small"
        disabled
        className="uw-model-trigger"
        title="模型目录暂不可达，请检查网络后重试"
      >
        模型目录暂不可达
      </Button>
    );
  }
  if (platform.length === 0 && (custom.length === 0 || !customAllowed)) {
    return (
      <Button
        size="small"
        disabled
        className="uw-model-trigger"
        title="平台尚未配置可用模型"
      >
        暂无可用模型
      </Button>
    );
  }

  const rows = activeTab === "platform" ? platform : custom;
  const current = [...platform, ...custom].find((model) => model.model_id === value);
  const choose = (modelId: string) => {
    onChange(modelId);
    setOpen(false);
  };
  // Escape 关闭并把焦点还给触发器；方向键在选项间移动（A4）
  const onPanelKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    const options = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(".uw-model-option-row"),
    );
    if (options.length === 0) return;
    const index = options.findIndex((node) => node === document.activeElement);
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % options.length;
    else if (event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else next = options.length - 1;
    event.preventDefault();
    options[next]?.focus();
  };
  const content = (
    <div className="uw-model-panel" role="dialog" aria-label="选择模型" onKeyDown={onPanelKeyDown}>
      {customAllowed && (
        <Segmented
          block
          size="small"
          aria-label="模型来源"
          value={activeTab}
          onChange={(next) => setTab(next as ModelTab)}
          options={[
            { label: "默认", value: "platform" },
            { label: "自定义", value: "custom" },
          ]}
        />
      )}
      <div className="uw-model-panel-list" role="listbox" aria-label="模型列表">
        {rows.map((model) => {
          const displayName = model.label || model.model_id;
          const isCustom = model.source === "custom";
          return (
            <div
              key={model.model_id}
              role="option"
              tabIndex={0}
              aria-selected={model.model_id === value}
              aria-label={isCustom ? `${displayName} 不消耗积分` : displayName}
              className={`uw-model-option-row${model.model_id === value ? " is-selected" : ""}`}
              onClick={(event) => {
                if ((event.target as Element).closest(".uw-price-hover") !== null) return;
                choose(model.model_id);
              }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                choose(model.model_id);
              }}
            >
              <ModelIcon
                iconUrl={iconUrlFor(model)}
                custom={isCustom}
                size={20}
              />
              <span className="uw-model-option-name">{displayName}</span>
              {isCustom
                ? <Tag>不消耗积分</Tag>
                : (
                  <ModelPriceHover
                    modelId={model.model_id}
                    modelName={displayName}
                    ariaLabel="模型价格与相对消耗参考"
                    popupContainer={popupToBody}
                  />
                )}
            </div>
          );
        })}
        {rows.length === 0 && (
          <div className="uw-model-panel-empty">
            {activeTab === "custom" ? "还没有自定义模型" : "暂无可用模型"}
          </div>
        )}
      </div>
      <div className="uw-model-panel-foot">
        {activeTab === "custom" && rows.length === 0 && (
          <Button
            size="small"
            type="link"
            onClick={() => {
              setOpen(false);
              navigate("/settings/models");
            }}
          >
            去添加
          </Button>
        )}
        <Button
          size="small"
          type="text"
          className="uw-model-manage"
          icon={<SettingOutlined aria-hidden />}
          onClick={() => {
            setOpen(false);
            onManage?.();
          }}
        >
          模型管理
        </Button>
      </div>
    </div>
  );

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="topRight"
      content={content}
      rootClassName="uw-model-popover"
    >
      <Button
        ref={triggerRef}
        size="small"
        type="text"
        className="uw-model-trigger"
        aria-label="模型"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
      >
        {current && (
          <ModelIcon
            iconUrl={iconUrlFor(current)}
            custom={current.source === "custom"}
            size={18}
          />
        )}
        {current?.label ?? value ?? "选择模型"}
        <IconChevronDown className="uw-model-trigger-caret" />
      </Button>
    </Popover>
  );
}
