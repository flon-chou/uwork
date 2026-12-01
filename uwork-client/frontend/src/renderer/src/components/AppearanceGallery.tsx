import { useRef } from "react";
import { CheckOutlined } from "@ant-design/icons";
import { message } from "antd";
import { appearanceStore, useAppearanceSelection } from "../appearanceStore";

type DefaultOption = "light" | "dark" | "system";

const OPTIONS: Array<{ value: DefaultOption; label: string }> = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

function Preview({ mode }: { mode: DefaultOption }) {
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
  const current = useAppearanceSelection();
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const choose = (mode: DefaultOption) => {
    appearanceStore.set(mode);
    void window.uwork.settings.setAppearance(mode).catch(() => {
      message.error("外观保存失败，请稍后重试");
    });
  };
  // 方向键在选项间移动且选中跟随焦点；Home/End 跳首尾（A4：roving tabindex 单一停靠点）
  const onKeyDown = (event: React.KeyboardEvent) => {
    const index = OPTIONS.findIndex((option) => option.value === current);
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = (index + 1) % OPTIONS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = (index - 1 + OPTIONS.length) % OPTIONS.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = OPTIONS.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    itemRefs.current[next]?.focus();
    choose(OPTIONS[next]!.value);
  };
  return (
    <div className="uw-appearance-gallery" role="radiogroup" aria-label="外观模式" onKeyDown={onKeyDown}>
      {OPTIONS.map((option, index) => (
        <button key={option.value} type="button" role="radio"
          ref={(node) => { itemRefs.current[index] = node; }}
          tabIndex={current === option.value ? 0 : -1}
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
