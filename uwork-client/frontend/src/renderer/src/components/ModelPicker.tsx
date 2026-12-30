import { useEffect, useRef, useState } from "react";
import { SettingOutlined } from "@ant-design/icons";
import { Button, Popover, Segmented, Tag } from "antd";
import { useNavigate } from "react-router";
import type { AuthCallResult, ModelRow, OverrideEntry } from "../api";
import { errorMessage } from "../copy/errors";
import { useByokProviders } from "../queries/customModels";
import { onShortcut, registerCommandAvailability } from "../shortcuts";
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
  /** 显示状态关闭的模型：不出现在下拉列表，当前模型触发器仍回显。 */
  hiddenModelIds?: ReadonlySet<string>;
  /** 提供后允许选择「账号默认模型」（value 为空串或 null），用于定时任务等非会话场景。 */
  defaultOptionLabel?: string;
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

/** 仅对话模型进入聊天选择器与偏好面：平台行按 model_purpose，自定义行按 purpose；unknown 一律排除。 */
export function isChatModel(model: ModelRow): boolean {
  if (model.source === "custom" || model.purpose !== undefined) {
    return model.purpose === "chat";
  }
  return model.model_purpose === "chat";
}

export function resolveComposerModel(
  models: ModelRow[],
  lastModelId: string | null | undefined,
  space?: ModelPolicySpace,
): string | null {
  const usable = applySpaceModelPolicy(models, space).filter(
    (model) => model.is_available && isChatModel(model),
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
  if (status === "denied" || result.status === 403) {
    const message = typeof result.body.message === "string" && result.body.message !== ""
      ? result.body.message : "模型切换被拒绝";
    return { kind: "error", message };
  }
  return { kind: "error", message: errorMessage(result) };
}

export function splitModels(models: ModelRow[], space?: ModelPolicySpace) {
  const usable = applySpaceModelPolicy(models, space).filter(
    (model) => model.is_available && isChatModel(model),
  );
  return {
    platform: usable.filter((model) => model.source !== "custom"),
    custom: usable.filter((model) => model.source === "custom"),
  };
}

/** 显示状态关闭＝偏好覆盖显式 `display: false`；未设置或读取失败视为显示。 */
export function hiddenModelIdsOf(
  overrides: Record<string, OverrideEntry> | undefined,
): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const [modelId, entry] of Object.entries(overrides ?? {})) {
    if (entry?.display === false) hidden.add(modelId);
  }
  return hidden;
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
  hiddenModelIds,
  defaultOptionLabel,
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
  const isDefaultValue = defaultOptionLabel !== undefined && (value === null || value === "");
  const showDefaultOption = defaultOptionLabel !== undefined && activeTab === "platform";
  const hasSelectable = showDefaultOption || platform.length > 0 || (custom.length > 0 && customAllowed);
  useEffect(() => {
    const offAvailability = registerCommandAvailability(
      "model.picker",
      () => !disabled && !loading && !catalogUnavailable && hasSelectable,
    );
    const offCommand = onShortcut((commandId) => {
      if (commandId !== "model.picker") return;
      setOpen(true);
      // Popover 内容异步挂载：延后一帧把焦点落到当前项，方向键/Enter 可直接选择
      window.setTimeout(() => {
        const panel = document.querySelector<HTMLElement>(".uw-model-panel");
        const target = panel?.querySelector<HTMLElement>(".uw-model-option-row.is-selected")
          ?? panel?.querySelector<HTMLElement>(".uw-model-option-row");
        target?.focus();
      }, 0);
    });
    return () => {
      offAvailability();
      offCommand();
    };
  }, [disabled, loading, catalogUnavailable, hasSelectable]);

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
  if (platform.length === 0 && (custom.length === 0 || !customAllowed) && defaultOptionLabel === undefined) {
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

  const allRows = activeTab === "platform" ? platform : custom;
  const rows = hiddenModelIds === undefined || hiddenModelIds.size === 0
    ? allRows
    : allRows.filter((model) => !hiddenModelIds.has(model.model_id));
  const current = isDefaultValue
    ? undefined
    : [...platform, ...custom].find((model) => model.model_id === value);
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
        {showDefaultOption && defaultOptionLabel !== undefined && (
          <div
            role="option"
            tabIndex={0}
            aria-selected={isDefaultValue}
            aria-label={defaultOptionLabel}
            className={`uw-model-option-row${isDefaultValue ? " is-selected" : ""}`}
            onClick={() => choose("")}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key !== "Enter" && event.key !== " ") return;
              event.preventDefault();
              choose("");
            }}
          >
            <span className="uw-model-option-icon" aria-hidden="true" />
            <span className="uw-model-option-name">{defaultOptionLabel}</span>
          </div>
        )}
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
        {rows.length === 0 && !showDefaultOption && (
          <div className="uw-model-panel-empty">
            {activeTab === "custom" && custom.length === 0 ? "还没有自定义模型" : "暂无可用模型"}
          </div>
        )}
      </div>
      <div className="uw-model-panel-foot">
        {activeTab === "custom" && custom.length === 0 && (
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
        <span className="uw-model-trigger-label">
          {isDefaultValue ? defaultOptionLabel : current?.label ?? value ?? "选择模型"}
        </span>
        <IconChevronDown className="uw-model-trigger-caret" />
      </Button>
    </Popover>
  );
}
