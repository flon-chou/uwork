import { CheckOutlined } from "@ant-design/icons";
import { message } from "antd";
import { appearanceStore, useAppearanceMode } from "../appearanceStore";
import type { AppearanceMode } from "../theme";

const OPTIONS: Array<{ value: AppearanceMode; label: string }> = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

function Preview({ mode }: { mode: AppearanceMode }) {
  if (mode === "system") {
    return (
      <span className="uw-appearance-preview uw-appearance-preview-system" aria-hidden="true">
        <span data-uw-brightness="light"><i /><b /><em /></span>
        <span data-uw-brightness="dark"><i /><b /><em /></span>
      </span>
    );
  }
  return (
    <span className="uw-appearance-preview" data-uw-brightness={mode} aria-hidden="true">
      <i /><b /><em />
    </span>
  );
}

export function AppearanceGallery() {
  const current = useAppearanceMode();
  const choose = (mode: AppearanceMode) => {
    appearanceStore.set(mode);
    void window.uwork.settings.setAppearance(mode).catch(() => {
      message.error("外观保存失败，请稍后重试");
    });
  };
  return (
    <div className="uw-appearance-gallery" role="radiogroup" aria-label="外观模式">
      {OPTIONS.map((option) => (
        <button key={option.value} type="button" role="radio"
          aria-label={`${option.label}外观`} aria-checked={current === option.value}
          className={`uw-appearance-card${current === option.value ? " uw-appearance-card-selected" : ""}`}
          onClick={() => choose(option.value)}>
          <Preview mode={option.value} />
          <span>{option.label}</span>
          {current === option.value && <CheckOutlined />}
        </button>
      ))}
    </div>
  );
}
